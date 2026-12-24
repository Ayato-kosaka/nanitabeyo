import { randomBytes, randomUUID } from "node:crypto";

/**
 * 適合試験。POS の側から見える結果だけで合否を決める（台帳の DB は見ない）。
 * 店舗のスタッフが台帳で行う操作は、台帳の画面を開いて行う（LedgerScreen）。
 */
export class ScenarioFailure extends Error {}

const check = (isOk, text) => {
	if (!isOk) throw new ScenarioFailure(text);
};
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
async function until(isDone, text, timeoutMs = 45_000) {
	const end = Date.now() + timeoutMs;
	for (;;) {
		const found = await isDone();
		if (found) return found;
		if (Date.now() > end) throw new ScenarioFailure(`${Math.round(timeoutMs / 1000)} 秒待っても、${text}`);
		await sleep(500);
	}
}
const CODE_LETTERS = "0123456789ABCDEFGHJKMNPQRSTVWXYZ";
const newCode = () => Array.from(randomBytes(8), (byte) => CODE_LETTERS[byte % 32]).join("");

/** 店舗のスタッフが、台帳の画面で行う操作の代わり */
class LedgerScreen {
	static async open(pos) {
		const { status, body } = await pos.launch({ view: "ledger", host: "webview" });
		check(status === 201, `台帳の画面を開けない（${status}）`);
		const opened = await exchange(pos, body.launch_url, null);
		check(opened.status < 300, `台帳の画面の接続を取得できない（${opened.status}）`);
		return new LedgerScreen(pos, dataOf(opened.body));
	}
	constructor(pos, session) {
		this.pos = pos;
		this.session = session;
		this.seq = Date.now();
	}
	call = async (method, rest, body) => {
		const path = `/v1/partner/embed/stores/${this.session.store.id}${rest}`;
		const reply = await this.pos.ledger.call(method, path, body, {
			authorization: `Embed ${this.session.token}`,
		});
		return { ...reply, body: dataOf(reply.body) };
	};
	async run(command) {
		const today = await this.pos.ledger.partner("GET", "/reservations?limit=1");
		const serviceDate = today.body?.data?.[0]?.service_date ?? this.serviceDate();
		const { body } = await this.call("POST", "/mutations", {
			mutations: [
				{
					mutationId: randomUUID(),
					deviceSeq: ++this.seq,
					v: 1,
					serviceDate,
					occurredMs: Date.now(),
					actor: { kind: "member", id: null, name: null },
					command,
				},
			],
		});
		const result = body?.results?.[0];
		check(result && !result.reason, `台帳の操作が断られた（${command.type}: ${result?.reason?.code ?? "返事なし"}）`);
	}
	serviceDate(atMs = Date.now()) {
		const { timeZone, dayEndHour } = this.session.store;
		return new Intl.DateTimeFormat("sv-SE", { timeZone }).format(atMs - (dayEndHour - 24) * 3_600_000);
	}
	/** 規則（営業時間・受付の締め切り）を超えて、今の予約を入れる */
	async reserve(table, extra = {}) {
		const id = randomUUID();
		await this.run({
			type: "reservation.create",
			id,
			code: newCode(),
			source: "phone",
			startMs: Math.floor(Date.now() / 900_000) * 900_000,
			partySize: 2,
			details: { guestName: "適合試験 太郎", guestPhoneE164: null },
			tableIds: [table.id],
			durationMinutes: 60,
			override: "適合試験",
			...extra,
		});
		return id;
	}
}
const dataOf = (body) => (body && typeof body === "object" && "data" in body && "success" in body ? body.data : body);

function exchange(pos, launchUrl, parentOrigin) {
	const url = new URL(launchUrl);
	return pos.ledger.call("POST", `/v1/partner/embed/connections/${url.pathname.split("/").at(-1)}/exchange`, {
		launch: new URLSearchParams(url.hash.slice(1)).get("launch"),
		parentOrigin,
	});
}

/** 空いていて、次の予約も無く、POS の卓と対応している卓 */
async function freeTables(pos, count) {
	const { status, body } = await pos.ledger.partner("GET", "/tables");
	check(status === 200, `卓の一覧を取得できない（${status}）`);
	const free = body.data.filter(
		(table) =>
			table.state === "vacant" &&
			!table.next_reservation &&
			table.pos_table_ids.length > 0 &&
			!pos.liveTicketAt(table.pos_table_ids[0]),
	);
	check(free.length >= count, `空いている卓が ${count} 卓必要（いまは ${free.length} 卓）`);
	return free.slice(0, count).map((table) => ({ ...table, posId: table.pos_table_ids[0] }));
}
const reservationOf = async (pos, id) => (await pos.ledger.partner("GET", `/reservations/${id}`)).body;
const isSent = (ticket) => ticket.sync.state === "sent";
async function finish(pos, ticket) {
	if (ticket.status === "open") await pos.pay(ticket.id, { method: "現金", leaves: true });
	else if (ticket.status === "paid") await pos.close(ticket.id);
	await until(() => isSent(ticket), "伝票を閉じたことが台帳に届かない");
}

export const SCENARIOS = [
	{
		id: 1,
		title: "予約のお客様が来店し、会計して退店する",
		async run(pos) {
			const [table] = await freeTables(pos, 1);
			const screen = await LedgerScreen.open(pos);
			const id = await screen.reserve(table);
			const ticket = pos.open({ tableId: table.posId, partySize: 2 });
			await until(() => isSent(ticket), "伝票が台帳に届かない");
			check(ticket.reservation?.id === id, "伝票が予約と結び付かない");
			check(ticket.reservation.status === "seated", "台帳が来店にならない");
			await pos.pay(ticket.id, { method: "現金", leaves: false });
			check((await reservationOf(pos, id)).status === "paid", "台帳が会計済みにならない");
			await finish(pos, ticket);
			check((await reservationOf(pos, id)).status === "left", "台帳が退店にならない");
			const [after] = (await pos.ledger.partner("GET", "/tables")).body.data.filter((row) => row.id === table.id);
			check(after.state === "vacant", "台帳の卓が空かない");
		},
	},
	{
		id: 2,
		title: "予約の無いお客様の伝票を開くと、台帳に来店が入る",
		async run(pos) {
			const [table] = await freeTables(pos, 1);
			const ticket = pos.open({ tableId: table.posId, partySize: 3 });
			await until(() => isSent(ticket), "伝票が台帳に届かない");
			check(ticket.sync.outcome === "applied", `反映されない（${ticket.sync.reviews}）`);
			const reservation = await reservationOf(pos, ticket.reservation.id);
			check(reservation.status === "seated" && reservation.party_size === 3, "来店の人数が違う");
			await finish(pos, ticket);
		},
	},
	{
		id: 3,
		title: "台帳で先に来店にすると、POS の伝票が開く",
		async run(pos) {
			const [table] = await freeTables(pos, 1);
			const screen = await LedgerScreen.open(pos);
			const id = await screen.reserve(table);
			await screen.run({ type: "reservation.action", id, action: "seat" });
			const ticket = await until(
				() => [...pos.tickets.values()].find((row) => row.reservation?.id === id),
				"POS の伝票が開かない",
			);
			check(ticket.tableIds[0] === table.posId, "別の卓の伝票が開いた");
			await until(() => isSent(ticket), "伝票が台帳に届かない");
			await finish(pos, ticket);
		},
	},
	{
		id: 4,
		title: "台帳で卓を変更したあとに会計しても、卓が元に戻らない",
		async run(pos) {
			const [table, other] = await freeTables(pos, 2);
			const ticket = pos.open({ tableId: table.posId, partySize: 2 });
			await until(() => isSent(ticket), "伝票が台帳に届かない");
			const screen = await LedgerScreen.open(pos);
			const { id } = ticket.reservation;
			await screen.run({ type: "seating.assign", reservationId: id, tableIds: [other.id], onConflict: "force" });
			// 通知がまだ届いていない POS が、古い卓のまま会計を送った場合
			ticket.sequence += 1;
			const reply = await pos.send(ticket.id, { ...pos.stateOf(ticket), status: "paid", pos_table_ids: [table.posId] });
			check(reply.status === 200, `会計を受け取らない（${reply.status}）`);
			const after = await reservationOf(pos, id);
			check(after.tables.map((row) => row.id).join() === other.id, "台帳の卓が元に戻った");
			await finish(pos, ticket);
		},
	},
	{
		id: 5,
		title: "同じ通知が 3 回届いても、順番が逆でも、結果が変わらない",
		async run(pos) {
			const [table] = await freeTables(pos, 1);
			const ticket = pos.open({ tableId: table.posId, partySize: 2 });
			await until(() => isSent(ticket), "伝票が台帳に届かない");
			const same = pos.stateOf(ticket);
			for (let i = 0; i < 3; i++) {
				const { body } = await pos.send(ticket.id, same);
				check(body.outcome === "duplicate", `同じ伝票が重複として扱われない（${body.outcome}）`);
			}
			const old = await pos.send(ticket.id, { ...same, sequence: same.sequence - 10, status: "closed" });
			check(old.body.outcome === "stale", `古い伝票が反映された（${old.body.outcome}）`);
			check((await reservationOf(pos, ticket.reservation.id)).status === "seated", "台帳の状態が変わった");
			if (pos.webhookSecret) {
				const { id } = ticket.reservation;
				const count = pos.tickets.size;
				const event = (version, status) => ({
					id: `evt_test_${randomUUID()}`,
					connection_id: pos.connection.id,
					type: "reservation.changed",
					occurred_at: new Date().toISOString(),
					data: { reservation_id: id, version, status, pos_table_ids: [table.posId], pos_ticket_ids: [ticket.id] },
				});
				const known = pos.versions.get(id);
				const message = pos.forge(event(known, "seated"));
				for (let i = 0; i < 3; i++) check(pos.receive(message.headers, message.body) === 204, "通知を受け取らない");
				const late = pos.forge(event(known - 1, "confirmed"));
				pos.receive(late.headers, late.body);
				await sleep(300);
				check(pos.tickets.size === count && ticket.status === "open", "重複・古い通知で POS の伝票が変わった");
			}
			await finish(pos, ticket);
		},
	},
	{
		id: 6,
		title: "通信が切れている間の 3 組が、復帰して 1 分以内に台帳へ入る",
		async run(pos) {
			const tables = await freeTables(pos, 3);
			pos.faults.isCut = true;
			let opened;
			try {
				opened = tables.map((table) => pos.open({ tableId: table.posId, partySize: 2 }));
				await sleep(1_500);
				check(pos.waiting().length >= 3, "送信待ちにならない");
			} finally {
				pos.faults.isCut = false;
			}
			await pos.flushAll();
			await until(() => opened.every(isSent), "3 組が台帳に入らない", 60_000);
			for (const ticket of opened) {
				check((await reservationOf(pos, ticket.reservation.id)).status === "seated", "来店になっていない");
			}
			for (const ticket of opened) await finish(pos, ticket);
		},
	},
	{
		id: 7,
		title: "通知を 12 分受け取れないと店舗に知らせが入り、復帰すると最後の状態が届く",
		isLong: true,
		async run(pos) {
			const [table, other] = await freeTables(pos, 2);
			let screen = await LedgerScreen.open(pos);
			const heard = (id, isRejected) =>
				pos.received.some((row) => row.reservationId === id && Boolean(row.isRejected) === isRejected);
			const alerts = async () => {
				const { body } = await screen.call("GET", `/snapshot?date=${screen.serviceDate()}`);
				return JSON.stringify(body).split("pos_webhook_failed").length - 1;
			};
			const before = await alerts();
			pos.faults.rejectsWebhook = true;
			let id;
			try {
				id = await screen.reserve(table);
				await until(() => heard(id, true), "通知が送られてこない");
				const isAlerted = async () => {
					await sleep(30_000);
					// 台帳の画面は 15 分で切れるので、毎回開き直す。待つ間の 1 回の通信の失敗では、不合格にしない
					const opened = await LedgerScreen.open(pos).catch((error) => {
						if (error instanceof ScenarioFailure) return null;
						throw error;
					});
					if (!opened) return false;
					screen = opened;
					return (await alerts()) === before + 1;
				};
				await until(isAlerted, "店舗の受付箱に知らせが入らない", 20 * 60_000);
			} finally {
				pos.faults.rejectsWebhook = false;
			}
			const next = await screen.reserve(other);
			await until(() => heard(next, false), "復帰したあとの通知が届かない");
			await until(() => heard(id, false), "受け取れなかった通知が、復帰しても届かない");
			for (const item of [id, next]) {
				await screen.run({ type: "reservation.action", id: item, action: "cancel", cancelledBy: "store" });
			}
		},
	},
	{
		id: 8,
		title: "同じ卓に予約が 2 件・対応していない卓でも、受け取って店舗に確認を求める",
		async run(pos) {
			const [table] = await freeTables(pos, 1);
			const screen = await LedgerScreen.open(pos);
			const start = Math.floor(Date.now() / 900_000) * 900_000;
			// 営業日の終わりの近くでは、翌営業日にかからないように少し前の 2 件にする
			const isLate = screen.serviceDate(start + 60 * 60_000) !== screen.serviceDate();
			const ids = [];
			for (const minutes of isLate ? [-60, -30] : [0, 30]) {
				ids.push(await screen.reserve(table, { startMs: start + minutes * 60_000, durationMinutes: 30 }));
			}
			const ticket = pos.open({ tableId: table.posId, partySize: 2 });
			await until(() => isSent(ticket), "伝票が台帳に届かない");
			check(ticket.sync.reviews.includes("reservation_ambiguous"), `確認を求めない（${ticket.sync.reviews}）`);
			await finish(pos, ticket);
			for (const id of ids) {
				await screen.run({ type: "reservation.action", id, action: "cancel", cancelledBy: "store" });
			}
			const odd = { id: `臨時-${Date.now() % 100_000}`, name: "臨時の卓", area: null, capacity: 2 };
			pos.tables.push(odd);
			try {
				await pos.sendTables();
				const loose = pos.open({ tableId: odd.id, partySize: 2 });
				await until(() => isSent(loose), "伝票が台帳に届かない");
				check(loose.sync.reviews.includes("table_not_mapped"), `確認を求めない（${loose.sync.reviews}）`);
				await finish(pos, loose);
			} finally {
				pos.tables = pos.tables.filter((item) => item !== odd);
				await pos.sendTables();
			}
		},
	},
	{
		id: 9,
		title: "ほかの店舗の接続キーでは、この店舗の予約を読めない",
		async run(pos) {
			const wrong = await pos.ledger.partner("GET", "/tables", undefined, { key: "nbk_test_not-a-key" });
			check(wrong.status === 401 && wrong.body?.code === "invalid_key", `誤った接続キーが通った（${wrong.status}）`);
			const [table] = await freeTables(pos, 1);
			const screen = await LedgerScreen.open(pos);
			const id = await screen.reserve(table);
			try {
				if (!process.env.LEDGER_OTHER_KEY && !pos.otherKey)
					return "ほかの店舗の接続キーが無いため、誤った接続キーだけを確認";
				const key = pos.otherKey ?? process.env.LEDGER_OTHER_KEY;
				const other = await pos.ledger.partner("GET", `/reservations/${id}`, undefined, { key });
				check(other.status === 404, `ほかの店舗から読めた（${other.status}）`);
			} finally {
				await screen.run({ type: "reservation.action", id, action: "cancel", cancelledBy: "store" });
			}
		},
	},
	{
		id: 10,
		title: "埋め込みの画面で登録した予約の履歴に、スタッフの名前が残る",
		async run(pos) {
			const [table] = await freeTables(pos, 1);
			const screen = await LedgerScreen.open(pos);
			const id = await screen.reserve(table);
			const { body } = await screen.call("GET", `/reservations/${id}/events`);
			check(JSON.stringify(body).includes(pos.staff().name), "履歴にスタッフの名前が無い");
			await screen.run({ type: "reservation.action", id, action: "cancel", cancelledBy: "store" });
		},
	},
	{
		id: 11,
		title: "許可していないサイトと、使用済みの URL では、台帳が開かない",
		async run(pos) {
			const { status, body } = await pos.launch({ view: "ledger" });
			check(status === 201, `台帳の画面を開けない（${status} ${body?.detail ?? ""}）`);
			const blocked = await exchange(pos, body.launch_url, "https://not-allowed.example");
			check(blocked.status === 403, `許可していないサイトで開けた（${blocked.status}）`);
			const once = await pos.launch({ view: "ledger", host: "webview" });
			check((await exchange(pos, once.body.launch_url, null)).status < 300, "1 回目が開けない");
			check((await exchange(pos, once.body.launch_url, null)).status === 401, "同じ URL で 2 回開けた");
		},
	},
	{
		id: 12,
		title: "会計を取り消すと、台帳が来店中に戻る",
		async run(pos) {
			const [table] = await freeTables(pos, 1);
			const ticket = pos.open({ tableId: table.posId, partySize: 2 });
			await until(() => isSent(ticket), "伝票が台帳に届かない");
			await pos.pay(ticket.id, { method: "カード", leaves: false });
			await pos.reopen(ticket.id);
			await until(() => isSent(ticket), "取り消しが台帳に届かない");
			check((await reservationOf(pos, ticket.reservation.id)).status === "seated", "来店中に戻らない");
			await finish(pos, ticket);
		},
	},
];

/** @returns {Promise<{id: number, isOk: boolean, text: string, seconds: number}>} */
export async function runScenario(pos, id) {
	const scenario = SCENARIOS.find((item) => item.id === id);
	const startMs = Date.now();
	const seconds = () => Math.round((Date.now() - startMs) / 100) / 10;
	if (!pos.connection) return { id, isOk: false, text: "台帳に接続していません", seconds: 0 };
	try {
		const text = (await scenario.run(pos)) ?? "";
		return { id, isOk: true, text, seconds: seconds() };
	} catch (error) {
		return { id, isOk: false, text: error instanceof Error ? error.message : String(error), seconds: seconds() };
	}
}
