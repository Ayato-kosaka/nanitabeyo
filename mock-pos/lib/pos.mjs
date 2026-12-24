import { randomBytes } from "node:crypto";
import { MENU_ITEMS, STAFF } from "./menu.mjs";
import { findProblem, sign } from "./webhook.mjs";

const RETRY_MS = [1_000, 2_000, 5_000, 10_000, 30_000];
const REFRESH_MS = 15_000;
const CATCH_UP_MS = 30_000;
const LOG_LIMIT = 100;
const LIVE = new Set(["open", "paid"]);

/**
 * POS の本体。卓・伝票・会計を持ち、台帳とは次の約束で話す。
 *
 * - 伝票は «いまの状態» を送る。届かない間も POS の操作は止めず、つながったら最後の状態だけを送る
 * - 台帳からの通知は、署名 → 重複（id）→ 版（version）の順に確かめてから使う
 * - 通知を取りこぼした分は GET /events で取り直す
 */
export class Pos {
	constructor(ledger, faults) {
		this.ledger = ledger;
		this.faults = faults;
		this.listeners = new Set();
		this.reset();
	}

	reset() {
		this.connection = null;
		this.connectionError = null;
		this.webhookSecret ??= "";
		/** @type {{id: string, name: string, area: string|null, capacity: number}[]} */
		this.tables = [];
		/** 台帳が返した卓の状態。POS の卓の ID から引く */
		this.ledgerTables = {};
		this.mappings = {};
		this.tickets = new Map();
		this.lastTicketNo = 0;
		this.seenEvents = new Set();
		this.versions = new Map();
		this.cursor = null;
		this.received = [];
		this.sent = [];
		this.notes = [];
		this.staffId = STAFF[1].id;
		this.sentCount = 0;
		clearInterval(this.refreshTimer);
		clearInterval(this.catchUpTimer);
	}

	// ---- 画面へ ----

	onChange(listener) {
		this.listeners.add(listener);
		return () => this.listeners.delete(listener);
	}
	changed() {
		for (const listener of this.listeners) listener();
	}
	note(text, tone = "info") {
		this.notes = [{ id: randomBytes(4).toString("hex"), text, tone, atMs: Date.now() }, ...this.notes].slice(0, 30);
		this.changed();
	}
	view() {
		return {
			connection: this.connection,
			connectionError: this.connectionError,
			hasWebhookSecret: Boolean(this.webhookSecret),
			tables: this.tables.map((table) => ({
				...table,
				mapping: this.mappings[table.id] ?? null,
				ledger: this.ledgerTables[table.id] ?? null,
			})),
			tickets: [...this.tickets.values()].map((ticket) => ({ ...ticket, total: totalOf(ticket) })),
			waiting: this.waiting().length,
			staffId: this.staffId,
			received: this.received,
			sent: this.sent,
			sentCount: this.sentCount,
			notes: this.notes,
			faults: this.faults,
		};
	}

	// ---- つなぐ ----

	now = () => Date.now() + this.faults.clockMs;

	async connect({ apiUrl, key, webhookSecret }) {
		this.reset();
		this.ledger.settings = { apiUrl: apiUrl.replace(/\/$/, ""), key };
		if (webhookSecret !== undefined) this.webhookSecret = webhookSecret;
		return this.start();
	}

	async start() {
		if (!this.ledger.isReady) return false;
		const { status, body } = await this.ledger.partner("GET", "/connection");
		if (status !== 200) {
			this.connectionError = explain(status, body);
			this.changed();
			// 台帳が後から起動することがある
			if (status === 0 || status >= 500) this.retryStart = setTimeout(() => void this.start(), 5_000);
			return false;
		}
		this.connection = body;
		this.connectionError = null;
		await this.refreshTables();
		await this.sendTables();
		await this.adoptSeated();
		if (this.cursor === null) {
			const position = await this.ledger.partner("GET", "/events");
			if (position.status === 200) this.cursor = position.body.next_cursor;
		}
		clearInterval(this.refreshTimer);
		clearInterval(this.catchUpTimer);
		this.refreshTimer = setInterval(() => void this.refreshTables(), REFRESH_MS);
		this.catchUpTimer = setInterval(() => void this.catchUp(), CATCH_UP_MS);
		this.changed();
		return true;
	}

	/**
	 * 台帳で来店中のお客様の伝票を開く。伝票はメモリーにしか無いので、このサーバーを起動し直すと
	 * 台帳だけが来店中のまま残る。同じ伝票の番号で開き直し、会計と退店をこの POS から続けられるようにする
	 */
	async adoptSeated() {
		const { status, body } = await this.ledger.partner("GET", "/reservations?status=seated,paid&limit=100");
		if (status !== 200) return;
		for (const row of body.data) {
			const tableId = row.tables.flatMap((table) => table.pos_table_ids)[0];
			const id = row.pos_ticket_ids.at(-1);
			if (!tableId || this.liveTicketAt(tableId) || this.tickets.has(id)) continue;
			const ticket = this.open({
				id,
				tableId,
				partySize: row.party_size,
				reservationId: row.id,
				guestName: row.guest.name ?? null,
				openedBy: "ledger",
				isPaid: row.status === "paid",
			});
			this.link(ticket, row);
		}
	}

	/** この POS の卓を、台帳の卓と同じ名前で作る（本物の POS は自分の卓を持っている） */
	async refreshTables() {
		const { status, body } = await this.ledger.partner("GET", "/tables");
		if (status !== 200) return;
		if (this.tables.length === 0) {
			this.tables = body.data.map((table, index) => ({
				id: table.pos_table_ids[0] ?? `P-${String(index + 1).padStart(2, "0")}`,
				name: table.name,
				area: table.area,
				capacity: table.max_party,
			}));
		}
		this.ledgerTables = Object.fromEntries(body.data.flatMap((table) => table.pos_table_ids.map((id) => [id, table])));
		this.changed();
	}

	async sendTables() {
		const { status, body } = await this.ledger.partner("PUT", "/pos-tables", {
			tables: this.tables.map((table) => ({
				pos_table_id: table.id,
				name: this.faults.hasOddNames ? `席番 ${table.id}` : table.name,
				area: table.area,
				capacity: table.capacity,
			})),
		});
		if (status !== 200) return false;
		this.mappings = Object.fromEntries(body.data.map((row) => [row.pos_table_id, row.mapping]));
		await this.refreshTables();
		return true;
	}

	// ---- 店舗の操作 ----

	staff = () => STAFF.find((item) => item.id === this.staffId);
	liveTicketAt = (tableId) =>
		[...this.tickets.values()].find((ticket) => LIVE.has(ticket.status) && ticket.tableIds.includes(tableId));
	ticket(id) {
		const ticket = this.tickets.get(id);
		if (!ticket) throw new Error("伝票が見つかりません");
		return ticket;
	}

	/** 伝票を開く。reservationId を省くと、台帳が卓と時刻から予約を探す */
	open({ id, tableId, partySize, reservationId, guestName = null, openedBy = "pos", isPaid = false }) {
		if (this.liveTicketAt(tableId)) throw new Error("この卓には、開いている伝票があります");
		this.lastTicketNo += 1;
		const ticket = {
			id: id ?? `t-${Date.now().toString(36)}-${randomBytes(3).toString("hex")}`,
			no: this.lastTicketNo,
			tableIds: [tableId],
			partySize,
			status: isPaid ? "paid" : "open",
			openedMs: this.now(),
			paidMs: isPaid ? this.now() : null,
			closedMs: null,
			method: null,
			items: [],
			reservationId,
			guest: guestName ? { name: guestName } : null,
			reservation: null,
			openedBy,
			sequence: 0,
			sync: { state: "waiting", outcome: null, reviews: [], attempts: 0 },
		};
		this.tickets.set(ticket.id, ticket);
		this.push(ticket);
		return ticket;
	}
	addItem(id, itemId, quantity = 1) {
		const ticket = this.ticket(id);
		const item = MENU_ITEMS.get(itemId);
		if (ticket.status !== "open" || !item) throw new Error("この伝票には追加できません");
		const line = ticket.items.find((row) => row.id === itemId);
		if (line) line.quantity += quantity;
		else ticket.items.push({ ...item, quantity });
		ticket.items = ticket.items.filter((row) => row.quantity > 0);
		// 注文の中身は台帳に送らない
		this.changed();
	}
	setParty(id, partySize) {
		const ticket = this.ticket(id);
		ticket.partySize = Math.max(1, Math.min(99, partySize));
		this.push(ticket);
	}
	move(id, tableId) {
		const ticket = this.ticket(id);
		if (this.liveTicketAt(tableId)) throw new Error("移動先の卓には、開いている伝票があります");
		ticket.tableIds = [tableId];
		this.push(ticket);
	}
	/** 会計する。leaves なら、続けて伝票を閉じる（台帳では退店になり、卓が空く） */
	async pay(id, { method, leaves }) {
		const ticket = this.ticket(id);
		if (ticket.status !== "open") throw new Error("この伝票は会計できません");
		ticket.status = "paid";
		ticket.paidMs = this.now();
		ticket.method = method;
		await this.push(ticket);
		if (leaves) await this.close(id);
	}
	async close(id) {
		const ticket = this.ticket(id);
		ticket.status = "closed";
		ticket.closedMs = this.now();
		await this.push(ticket);
	}
	/** 会計の取り消し */
	async reopen(id) {
		const ticket = this.ticket(id);
		const other = this.liveTicketAt(ticket.tableIds[0]);
		if (other && other.id !== id) throw new Error("この卓には、ほかの伝票が開いています");
		ticket.status = "open";
		ticket.paidMs = null;
		ticket.closedMs = null;
		await this.push(ticket);
	}
	/** 開け間違いの取り消し */
	async void(id) {
		const ticket = this.ticket(id);
		ticket.status = "void";
		ticket.closedMs = this.now();
		await this.push(ticket);
	}

	// ---- 台帳へ送る ----

	stateOf(ticket) {
		const total = totalOf(ticket);
		return {
			sequence: ticket.sequence,
			occurred_at: new Date(ticket.changedMs).toISOString(),
			opened_at: new Date(ticket.openedMs).toISOString(),
			status: ticket.status,
			pos_table_ids: ticket.tableIds,
			party_size: ticket.partySize,
			...(ticket.reservationId === undefined ? {} : { reservation_id: ticket.reservationId }),
			checks: [
				{
					pos_check_id: `${ticket.id}.1`,
					status: ticket.status === "void" ? "void" : ticket.paidMs ? "paid" : "open",
					total: { amount: total, currency: "JPY" },
				},
			],
			actor: ticket.actor,
			device_id: "mock-pos-1",
		};
	}
	waiting = () => [...this.tickets.values()].filter((ticket) => ticket.sync.state === "waiting");

	/** 伝票のいまの状態を送る。届かなければ間隔を空けて送り直す。会計は待たせない */
	push(ticket) {
		// 端末の時計が戻っても、番号は必ず増やす
		ticket.sequence = Math.max(Date.now(), ticket.sequence + 1);
		ticket.changedMs = this.now();
		const { id, name } = this.staff();
		ticket.actor = { id, name };
		ticket.sync = { ...ticket.sync, state: "waiting", attempts: 0 };
		this.changed();
		return this.flush(ticket);
	}
	async flush(ticket) {
		clearTimeout(ticket.timer);
		const { sequence } = ticket;
		const body = this.stateOf(ticket);
		const reply = await this.send(ticket.id, body);
		if (this.faults.sendsTwice) await this.send(ticket.id, body);
		if (this.faults.swapsOrder) await this.send(ticket.id, { ...body, sequence: sequence - 1, status: "open" });
		// 送っている間に、次の操作で状態が変わった
		if (ticket.sequence !== sequence) return;
		if (reply.status === 200) {
			const { outcome, reviews, reservation } = reply.body;
			ticket.sync = { state: "sent", outcome, reviews, attempts: 0 };
			if (reservation) this.link(ticket, reservation);
			if (outcome === "needs_review")
				this.note(`伝票 #${ticket.no}: 台帳での確認が必要です（${reviewText(reviews)}）`, "warn");
			void this.refreshTables();
		} else if (reply.status === 0 || reply.status === 429 || reply.status >= 500) {
			const { attempts } = ticket.sync;
			ticket.sync = { ...ticket.sync, attempts: attempts + 1 };
			const delay = Math.max(reply.retryAfterMs, RETRY_MS[Math.min(attempts, RETRY_MS.length - 1)]);
			ticket.timer = setTimeout(() => void this.flush(ticket), delay);
		} else {
			// 送り直しても直らない。POS の操作は続けられる
			ticket.sync = { state: "failed", outcome: explain(reply.status, reply.body), reviews: [], attempts: 0 };
			this.note(`伝票 #${ticket.no}: 台帳へ送れませんでした（${explain(reply.status, reply.body)}）`, "danger");
		}
		this.changed();
	}
	async send(id, body) {
		const reply = await this.ledger.partner("PUT", `/tickets/${id}`, body);
		this.sentCount += 1;
		this.sent = [
			{
				atMs: Date.now(),
				ticketId: id,
				status: body.status,
				sequence: body.sequence,
				http: reply.status,
				outcome: reply.body?.outcome ?? reply.body?.code ?? null,
			},
			...this.sent,
		].slice(0, LOG_LIMIT);
		return reply;
	}
	/** つながったら、待っている伝票をすぐ送る */
	flushAll = () => Promise.all(this.waiting().map((ticket) => this.flush(ticket)));

	link(ticket, reservation) {
		ticket.reservation = {
			id: reservation.id,
			code: reservation.code,
			status: reservation.status,
			startsAt: reservation.starts_at,
			partySize: reservation.party_size,
			courses: reservation.courses,
		};
		if (reservation.guest && Object.keys(reservation.guest).length > 0) ticket.guest = reservation.guest;
		this.versions.set(reservation.id, Math.max(reservation.version, this.versions.get(reservation.id) ?? 0));
	}

	// ---- 台帳から受け取る ----

	/** 通知を 1 通受け取る。返すのは HTTP の番号 */
	receive(headers, body) {
		const entry = {
			atMs: Date.now(),
			id: headers["webhook-id"] ?? "",
			type: "",
			summary: "",
			problem: null,
			handled: "",
		};
		const secret = this.faults.hasWrongSecret ? "whsec_d3Jvbmctc2VjcmV0LXdyb25nLXNlY3JldA==" : this.webhookSecret;
		entry.problem = findProblem({ secret, headers, body, nowMs: this.now() });
		let event = null;
		try {
			event = JSON.parse(body);
			entry.type = event.type;
			entry.reservationId = event.data.reservation_id ?? null;
			entry.summary = [event.data.status, event.data.pos_table_ids?.join("・")].filter(Boolean).join(" ");
		} catch {
			entry.problem ??= "本文を読めません";
		}
		this.received = [entry, ...this.received].slice(0, LOG_LIMIT);
		if (this.faults.rejectsWebhook) {
			entry.isRejected = true;
			entry.handled = "500 を返しました（再現した障害）";
			this.changed();
			return 500;
		}
		if (entry.problem) {
			entry.handled = "受け取りませんでした";
			this.changed();
			return 401;
		}
		// 先に 2xx を返し、中身はあとで処理する
		setImmediate(() => void this.handle(event).then((handled) => ((entry.handled = handled), this.changed())));
		return 204;
	}

	/** @returns {Promise<string>} 何をしたか */
	async handle(event) {
		if (this.seenEvents.has(event.id)) return "重複のため無視";
		this.seenEvents.add(event.id);
		if (event.type === "ping") return "テスト送信を受け取りました";
		if (event.type === "connection.changed") {
			await this.start();
			return "接続の状態を取り直しました";
		}
		if (event.type === "tables.changed") {
			await this.refreshTables();
			return "卓を取り直しました";
		}
		if (event.type !== "reservation.changed") return "知らない種類のため無視";
		const { reservation_id: id, version } = event.data;
		if (version < (this.versions.get(id) ?? 0)) return "古い版のため無視";
		this.versions.set(id, version);
		const done = await this.follow(event.data);
		await this.refreshTables();
		return done;
	}

	/** 台帳の変化を、POS の卓と伝票へ反映する */
	async follow({ reservation_id: id, status, pos_table_ids: tableIds = [], pos_ticket_ids: ticketIds = [] }) {
		const ticket = [...this.tickets.values()].find((row) => LIVE.has(row.status) && row.reservation?.id === id);
		if (!ticket) {
			const isForUs = status === "seated" && tableIds.length > 0 && ticketIds.length === 0;
			if (!isForUs) return "卓の表示を更新";
			if (this.liveTicketAt(tableIds[0])) {
				this.note(
					`台帳で ${this.nameOf(tableIds[0])} が来店になりましたが、この卓には開いている伝票があります`,
					"warn",
				);
				return "開いている伝票があるため、そのまま";
			}
			const { status: http, body } = await this.ledger.partner("GET", `/reservations/${id}`);
			if (http !== 200) return `予約を取得できませんでした（${http}）`;
			// 取りに行っている間に、店舗のスタッフが同じ卓を開けた
			if (this.liveTicketAt(tableIds[0])) return "開いている伝票があるため、そのまま";
			const opened = this.open({
				tableId: tableIds[0],
				partySize: body.party_size,
				reservationId: id,
				guestName: body.guest.name ?? null,
				openedBy: "ledger",
			});
			this.link(opened, body);
			this.note(`台帳で来店になったため、${this.nameOf(tableIds[0])} の伝票 #${opened.no} を開きました`);
			return `伝票 #${opened.no} を開きました`;
		}
		if (status === "seated" && tableIds.length > 0 && !tableIds.includes(ticket.tableIds[0])) {
			const from = this.nameOf(ticket.tableIds[0]);
			ticket.tableIds = [tableIds[0]];
			this.note(`台帳での変更に合わせて、伝票 #${ticket.no} を ${from} から ${this.nameOf(tableIds[0])} へ移しました`);
			return `伝票 #${ticket.no} の卓を変更`;
		}
		if (["confirmed", "cancelled", "no_show"].includes(status)) {
			if (ticket.items.length > 0) {
				this.note(`台帳で伝票 #${ticket.no} の来店が取り消されました。注文があるため、伝票は残しています`, "warn");
				return "注文があるため、そのまま";
			}
			ticket.status = "void";
			ticket.closedMs = this.now();
			this.note(`台帳で来店が取り消されたため、伝票 #${ticket.no} を取り消しました`);
			await this.push(ticket);
			return `伝票 #${ticket.no} を取り消し`;
		}
		if (status === "left") {
			this.note(`台帳では退店済みです。伝票 #${ticket.no} の会計を確認してください`, "warn");
			return "会計の確認を表示";
		}
		return "卓の表示を更新";
	}
	nameOf = (tableId) => this.tables.find((table) => table.id === tableId)?.name ?? tableId;

	/** 受け取れなかった間の変化を取り直す */
	async catchUp() {
		if (!this.connection || this.cursor === null) return;
		for (let page = 0; page < 20; page++) {
			const { status, body } = await this.ledger.partner("GET", `/events?after=${encodeURIComponent(this.cursor)}`);
			if (status === 410) {
				this.cursor = null;
				await this.start();
				return;
			}
			if (status !== 200) return;
			for (const event of body.data) {
				if (this.seenEvents.has(event.id)) continue;
				const handled = await this.handle(event);
				this.received = [
					{
						atMs: Date.now(),
						id: event.id,
						type: event.type,
						summary: [event.data.status, event.data.pos_table_ids?.join("・")].filter(Boolean).join(" "),
						problem: null,
						handled: `取り直し: ${handled}`,
					},
					...this.received,
				].slice(0, LOG_LIMIT);
			}
			this.cursor = body.next_cursor;
			if (!body.has_more) break;
		}
		this.changed();
	}

	/** 試験で使う、台帳と同じ形の署名つきの通知 */
	forge(event) {
		const body = JSON.stringify(event);
		const timestamp = Math.floor(this.now() / 1000);
		return {
			body,
			headers: {
				"webhook-id": event.id,
				"webhook-timestamp": String(timestamp),
				"webhook-signature": sign(this.webhookSecret, event.id, timestamp, body),
			},
		};
	}

	// ---- 台帳の画面を開く ----

	launch(input) {
		const { id, name, role } = this.staff();
		return this.ledger.partner("POST", "/embed/launches", {
			host: "iframe",
			actor: { id, name, role },
			device_id: "mock-pos-1",
			...input,
		});
	}
}

export const totalOf = (ticket) => ticket.items.reduce((sum, item) => sum + item.price * item.quantity, 0);

const REVIEW_TEXT = {
	table_not_mapped: "台帳の卓と対応していない卓",
	reservation_ambiguous: "同じ卓に予約が 2 件",
	reservation_not_found: "予約が見つからない",
	table_occupied: "台帳で使用中の卓",
	reopen_but_table_taken: "卓が次のお客様で使用中",
	not_applied: "台帳に反映できない内容",
};
const reviewText = (reviews) => reviews.map((key) => REVIEW_TEXT[key] ?? key).join("・");

export function explain(status, body) {
	if (status === 0) return "台帳に接続できません";
	return `${status} ${body?.detail ?? body?.title ?? body?.code ?? ""}`.trim();
}
