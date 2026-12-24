import { LedgerFrame } from "/embed.js";
import { clock, elapsed, html, yen } from "/html.js";

const TABS = [
	["floor", "卓"],
	["ledger", "予約台帳"],
	["tickets", "伝票"],
	["test", "通知・試験"],
	["settings", "設定"],
];
const LIVE = ["open", "paid"];
const TICKET_TEXT = { open: "来店中", paid: "会計済み", closed: "退店", void: "取消" };
const WIDTHS = [
	["", "画面に合わせる"],
	["320", "320"],
	["480", "480"],
	["768", "768"],
];
const FAULTS = [
	["isCut", "通信を切断する", "台帳との通信がつながらない状態にします"],
	["isFailing", "台帳が 500 を返す", "台帳の障害と同じ状態にします"],
	["sendsTwice", "伝票を 2 回送る", "同じ伝票を続けて 2 回送ります"],
	["swapsOrder", "伝票の順番を入れ替える", "新しい伝票の後に、古い伝票を送ります"],
	["rejectsWebhook", "通知に 500 を返す", "台帳からの通知を受け取れない状態にします"],
	["hasWrongSecret", "通知の署名の値を誤る", "台帳からの通知の署名が一致しない状態にします"],
	["hasOddNames", "卓の名前を台帳と変える", "卓の自動の対応づけができない名前で送り直します"],
];

let state = null;
const ui = {
	tab: location.hash.slice(1) || "floor",
	tableId: null,
	category: "drink",
	isOrdering: false,
	party: 2,
	dialog: null,
	width: "",
	isLinked: true,
	busy: null,
};
const $ = (id) => document.getElementById(id);

// ---- 送る ----

async function act(type, input = {}) {
	const response = await fetch("/api/action", {
		method: "POST",
		headers: { "content-type": "application/json" },
		body: JSON.stringify({ type, ...input }),
	}).catch(() => null);
	if (!response) throw new Error("レジのサーバーに接続できません");
	const { data, error } = await response.json();
	if (!response.ok) throw new Error(error);
	return data;
}
async function run(type, input) {
	try {
		return await act(type, input);
	} catch (error) {
		toast(error.message, "danger");
		return null;
	}
}
function toast(text, tone = "info") {
	const item = document.createElement("p");
	item.className = `toast ${tone}`;
	item.textContent = text;
	$("toasts").append(item);
	setTimeout(() => item.remove(), 6000);
}

// ---- 台帳の画面 ----

let ledgerTab = null;
let modalFrame = null;
function onLedgerMessage(message, close) {
	if (message.type === "reservation.saved") void act("refresh").catch(() => {});
	if (message.type === "close") close?.();
}
function showLedgerTab() {
	const host = $("ledger");
	if (!state?.connection) return;
	if (!ledgerTab) {
		host.innerHTML = html`<div class="ledger-bar">
				<p>台帳の画面（別のサイト）を、この枠の中に表示しています</p>
				<label
					>枠の幅
					<select id="width">
						${WIDTHS.map(([value, label]) => html`<option value="${value}">${label}</option>`)}
					</select></label
				>
				<button type="button" class="btn" data-act="reload-ledger">開き直す</button>
			</div>
			<div class="frame" id="ledger-frame"></div>`;
		$("width").onchange = (event) =>
			($("ledger-frame").style.maxWidth = event.target.value ? `${event.target.value}px` : "");
		ledgerTab = new LedgerFrame($("ledger-frame"), {
			launch: () => act("launch", { view: "ledger", params: {} }),
			onMessage: (message) => onLedgerMessage(message),
			onError: (text) => toast(text, "danger"),
		});
		void ledgerTab.open();
	} else ledgerTab.post({ type: "refresh" });
}
/** 予約の登録・詳細・お客様は、レジの画面の上に重ねて開く */
function openModal(title, view, params) {
	ui.dialog = null;
	renderOverlay();
	$("overlay").innerHTML = html`<div class="scrim">
		<div class="modal wide" role="dialog" aria-modal="true" aria-label="${title}">
			<header>
				<h2>${title}</h2>
				<button type="button" class="btn quiet" data-act="close-dialog">閉じる</button>
			</header>
			<div class="frame" id="modal-frame"></div>
		</div>
	</div>`;
	modalFrame = new LedgerFrame($("modal-frame"), {
		launch: () => act("launch", { view, params }),
		onMessage: (message) => onLedgerMessage(message, closeDialog),
		onError: (text) => {
			closeDialog();
			toast(text, "danger");
		},
	});
	void modalFrame.open();
}
function closeDialog() {
	modalFrame?.close();
	modalFrame = null;
	ui.dialog = null;
	renderOverlay();
}

// ---- 描く ----

const tableOf = (id) => state.tables.find((table) => table.id === id);
const liveTicket = (tableId) => state.tickets.find((t) => LIVE.includes(t.status) && t.tableIds.includes(tableId));
const guestName = (ticket) => (ticket.guest?.name ? `${ticket.guest.name} 様` : "予約なし");

function syncText(ticket) {
	const { state: at, outcome, attempts } = ticket.sync;
	if (at === "waiting")
		return html`<span class="sync wait"
			>台帳へ送信中${attempts > 0 ? `（${attempts} 回目の再送を待っています）` : ""}</span
		>`;
	if (at === "failed") return html`<span class="sync bad">台帳へ送れませんでした: ${outcome}</span>`;
	if (outcome === "needs_review") return html`<span class="sync wait">台帳で確認が必要です</span>`;
	return html`<span class="sync ok">台帳に反映済み</span>`;
}

function render() {
	if (!state) return;
	const { connection } = state;
	$("tabs").innerHTML = html`${TABS.map(
		([key, label]) =>
			html`<button type="button" data-act="tab" data-key="${key}" ${key === ui.tab ? "aria-current=page" : ""}>
				${label}
			</button>`,
	)}`;
	const line = !ui.isLinked
		? ["bad", "レジのサーバーに接続できません"]
		: !connection
			? ["bad", "台帳: 未接続"]
			: state.faults.isCut
				? ["bad", "台帳: 切断中（試験）"]
				: state.waiting > 0
					? ["wait", `台帳: 送信待ち ${state.waiting} 件`]
					: ["ok", "台帳: 接続中"];
	// 選んでいる最中に選択肢を作り直さない
	if (document.activeElement?.id !== "staff") {
		$("status").innerHTML = html`<span class="dot ${line[0]}">${line[1]}</span>
			<label class="staff"
				><span>担当</span
				><select id="staff">
					${state.staff.map(
						(item) =>
							html`<option value="${item.id}" ${item.id === state.staffId ? "selected" : ""}>${item.name}</option>`,
					)}
				</select></label
			>`;
		$("staff").onchange = (event) => {
			void run("staff", { staffId: event.target.value });
			event.target.blur();
			// 台帳の画面の権限は、開いた人で決まる
			ledgerTab?.close();
			ledgerTab = null;
		};
	}
	const isLedger = ui.tab === "ledger" && connection;
	$("ledger").hidden = !isLedger;
	$("main").hidden = Boolean(isLedger);
	if (isLedger) return showLedgerTab();
	const typed = document.activeElement?.closest?.("form.settings");
	if (typed) return;
	const scroll = [...document.querySelectorAll("[data-scroll]")].map((el) => [el.dataset.scroll, el.scrollTop]);
	const screens = {
		floor: floorScreen,
		ledger: notConnected,
		tickets: ticketsScreen,
		test: testScreen,
		settings: settingsScreen,
	};
	$("main").innerHTML = (screens[ui.tab] ?? floorScreen)();
	for (const [name, top] of scroll) {
		const el = document.querySelector(`[data-scroll="${name}"]`);
		if (el) el.scrollTop = top;
	}
}

const notConnected = () =>
	html`<div class="empty">
		<h2>台帳につながっていません</h2>
		<p>${state.connectionError ?? "台帳の「設定 > レジ（POS）」で発行した接続キーを登録してください。"}</p>
		<p>つながっていない間も、卓・注文・会計は使えます。</p>
		<button type="button" class="btn primary" data-act="tab" data-key="settings">設定を開く</button>
	</div>`;

function tile(table) {
	const ticket = liveTicket(table.id);
	const { ledger } = table;
	const next = ledger?.next_reservation;
	const kind = ticket
		? ticket.status
		: ledger?.state === "blocked"
			? "blocked"
			: ledger?.state === "occupied" || ledger?.state === "paid"
				? "elsewhere"
				: "vacant";
	const isLate = next && Date.parse(next.starts_at) < Date.now();
	return html`<button
		type="button"
		class="tile ${kind}"
		data-act="table"
		data-id="${table.id}"
		data-testid="table-${table.name}"
		${ui.tableId === table.id ? "aria-pressed=true" : ""}>
		<span class="tile-name">${table.name}</span>
		${ticket
			? html`<span class="tile-main">${ticket.partySize}名<small>${elapsed(ticket.openedMs)}</small></span>
					<span class="tile-sub">${guestName(ticket)}</span>
					<span class="tile-foot"
						>${ticket.status === "paid" ? "会計済み" : yen(ticket.total)}${ticket.sync.state === "waiting"
							? html`<i title="台帳へ送信中">送信中</i>`
							: ""}</span
					>`
			: html`<span class="tile-main free"
					>${{ blocked: "使用停止", elsewhere: "台帳で来店中" }[kind] ?? "空席"}<small
						>${table.capacity}名席</small
					></span
				>`}
		${next
			? html`<span class="tile-next ${isLate ? "late" : ""}"
					>${clock(next.starts_at)} ${next.guest_name ? `${next.guest_name} 様` : "予約"} ${next.party_size}名</span
				>`
			: ""}
	</button>`;
}

function floorScreen() {
	const ticket = ui.tableId && liveTicket(ui.tableId);
	if (state.tables.length === 0) return notConnected();
	const areas = [...new Set(state.tables.map((table) => table.area ?? "店内"))];
	const count = (kind) => state.tables.filter((table) => liveTicket(table.id)?.status === kind).length;
	return html`<div class="floor ${ui.tableId ? "has-slip" : ""}">
		<div class="board" data-scroll="board">
			${ticket && ui.isOrdering && ticket.status === "open"
				? menuBoard(ticket)
				: html`<p class="counts">
							<b>来店中 ${count("open")}</b><b>会計済み ${count("paid")}</b
							><b>空席 ${state.tables.filter((t) => !liveTicket(t.id)).length}</b>
						</p>
						${areas.map(
							(area) =>
								html`<section>
									<h2>${area}</h2>
									<div class="tiles">${state.tables.filter((table) => (table.area ?? "店内") === area).map(tile)}</div>
								</section>`,
						)}`}
		</div>
		${ui.tableId
			? slip(tableOf(ui.tableId), ticket)
			: html`<aside class="slip hint"><p>卓を選ぶと、伝票が開きます</p></aside>`}
	</div>`;
}

function menuBoard(ticket) {
	const group = state.menu.find((item) => item.id === ui.category) ?? state.menu[0];
	return html`<div class="menu">
		<button type="button" class="btn" data-act="order" data-on="">卓の一覧へ戻る</button>
		<div class="cats">
			${state.menu.map(
				(item) =>
					html`<button
						type="button"
						data-act="category"
						data-key="${item.id}"
						${item.id === group.id ? "aria-pressed=true" : ""}>
						${item.name}
					</button>`,
			)}
		</div>
		<div class="dishes">
			${group.items.map(
				(item) =>
					html`<button type="button" class="dish" data-act="add" data-ticket="${ticket.id}" data-item="${item.id}">
						<span>${item.name}</span><b>${yen(item.price)}</b>
					</button>`,
			)}
		</div>
	</div>`;
}

function slip(table, ticket) {
	if (!table) return "";
	const next = table.ledger?.next_reservation;
	const head = html`<header>
		<h2>${table.name}</h2>
		${ticket
			? html`<span class="chip ${ticket.status}">${TICKET_TEXT[ticket.status]}</span>`
			: html`<span class="chip">空席</span>`}
		<button type="button" class="btn quiet" data-act="table" data-id="">閉じる</button>
	</header>`;
	if (!ticket) {
		const elsewhere = table.ledger?.current_reservation;
		return html`<aside class="slip">
			${head}
			<div class="slip-body">
				${elsewhere
					? html`<div class="card warn">
							<b>台帳では来店中です</b>
							<p>${elsewhere.guest_name ?? "お名前なし"} 様 ${elsewhere.party_size}名</p>
						</div>`
					: ""}
				${next
					? html`<div class="card">
							<small>次の予約</small><b>${clock(next.starts_at)} ${next.guest_name ? `${next.guest_name} 様` : ""}</b>
							<p>${next.party_size}名</p>
							<button
								type="button"
								class="btn primary block"
								data-act="open"
								data-table="${table.id}"
								data-party="${next.party_size}"
								data-reservation="${next.id}"
								data-testid="open-booked">
								このお客様をご案内する
							</button>
							<button type="button" class="btn block" data-act="detail" data-reservation="${next.id}">
								予約の内容を見る
							</button>
						</div>`
					: html`<p class="muted">この卓に近い時刻の予約はありません</p>`}
				<div class="card">
					<small>予約の無いお客様</small>
					<div class="stepper">
						<button type="button" data-act="count" data-by="-1" aria-label="1 名減らす">−</button><b>${ui.party}名</b
						><button type="button" data-act="count" data-by="1" aria-label="1 名増やす">＋</button>
					</div>
					<button
						type="button"
						class="btn block ${next ? "" : "primary"}"
						data-act="open"
						data-table="${table.id}"
						data-party="${ui.party}"
						data-testid="open-walkin">
						伝票を開く
					</button>
				</div>
				<button type="button" class="btn block" data-act="book" data-table="${table.id}">この卓の予約を登録する</button>
				${table.mapping === "unmapped"
					? html`<p class="card warn">
							この卓は、台帳の卓と対応していません。台帳の「設定 &gt; レジ（POS）」で選んでください。
						</p>`
					: ""}
			</div>
		</aside>`;
	}
	const allergies = ticket.guest?.allergies ?? [];
	const isOpen = ticket.status === "open";
	return html`<aside class="slip">
		${head}
		<div class="slip-body" data-scroll="slip">
			<div class="who">
				<b>${guestName(ticket)}</b
				><span>伝票 #${ticket.no} / ${clock(ticket.openedMs)} 開始（${elapsed(ticket.openedMs)}）</span>${syncText(
					ticket,
				)}
				${ticket.openedBy === "ledger" ? html`<span class="muted">台帳で来店になったため開きました</span>` : ""}
			</div>
			${allergies.length > 0 ? html`<p class="allergy">アレルギー: ${allergies.join("・")}</p>` : ""}
			${ticket.guest?.notes ? html`<p class="card">${ticket.guest.notes}</p>` : ""}
			${next && next.id !== ticket.reservation?.id
				? html`<p class="card">次の予約: ${clock(next.starts_at)} ${next.guest_name ?? ""} ${next.party_size}名</p>`
				: ""}
			<div class="row">
				<span>人数</span>
				<div class="stepper">
					<button
						type="button"
						data-act="party"
						data-ticket="${ticket.id}"
						data-n="${ticket.partySize - 1}"
						${isOpen && ticket.partySize > 1 ? "" : "disabled"}
						aria-label="1 名減らす">
						−</button
					><b>${ticket.partySize}名</b
					><button
						type="button"
						data-act="party"
						data-ticket="${ticket.id}"
						data-n="${ticket.partySize + 1}"
						${isOpen ? "" : "disabled"}
						aria-label="1 名増やす">
						＋
					</button>
				</div>
			</div>
			<ul class="lines">
				${ticket.items.length === 0
					? html`<li class="muted">注文はまだありません</li>`
					: ticket.items.map(
							(item) =>
								html`<li>
									<span>${item.name}<small>${yen(item.price)}</small></span>
									${isOpen
										? html`<div class="stepper small">
												<button
													type="button"
													data-act="add"
													data-ticket="${ticket.id}"
													data-item="${item.id}"
													data-n="-1"
													aria-label="${item.name}を 1 つ減らす">
													−</button
												><b>${item.quantity}</b
												><button
													type="button"
													data-act="add"
													data-ticket="${ticket.id}"
													data-item="${item.id}"
													aria-label="${item.name}を 1 つ増やす">
													＋
												</button>
											</div>`
										: html`<b>${item.quantity}</b>`}
									<b class="sum">${yen(item.price * item.quantity)}</b>
								</li>`,
						)}
			</ul>
			<div class="links">
				${ticket.reservation
					? html`<button type="button" class="btn" data-act="detail" data-ticket="${ticket.id}">予約の内容</button
							>${ticket.guest?.name
								? html`<button type="button" class="btn" data-act="guest" data-ticket="${ticket.id}">
										お客様の情報
									</button>`
								: ""}`
					: ""}
				${isOpen
					? html`<button type="button" class="btn" data-act="dialog" data-kind="move">卓を変更する</button
							><button type="button" class="btn" data-act="dialog" data-kind="void">伝票を取り消す</button>`
					: ""}
			</div>
		</div>
		<footer>
			<p class="total"><span>合計（税込）</span><b data-testid="total">${yen(ticket.total)}</b></p>
			${isOpen
				? html`<div class="actions">
						<button type="button" class="btn big" data-act="order" data-on="1">注文を追加する</button
						><button type="button" class="btn big primary" data-act="dialog" data-kind="pay" data-testid="pay">
							会計する
						</button>
					</div>`
				: html`<div class="actions">
						<button type="button" class="btn big" data-act="reopen" data-ticket="${ticket.id}">会計を取り消す</button
						><button
							type="button"
							class="btn big primary"
							data-act="close"
							data-ticket="${ticket.id}"
							data-testid="leave">
							退店・卓を空ける
						</button>
					</div>`}
		</footer>
	</aside>`;
}

function ticketsScreen() {
	const rows = [...state.tickets].sort((a, b) => b.no - a.no);
	if (rows.length === 0)
		return html`<div class="empty">
			<h2>伝票はまだありません</h2>
			<p>卓を選んで伝票を開くと、ここに並びます。</p>
		</div>`;
	return html`<div class="page" data-scroll="page">
		<h1>伝票</h1>
		<div class="scroll-x">
			<table>
				<thead>
					<tr>
						<th>番号</th>
						<th>卓</th>
						<th>お客様</th>
						<th>人数</th>
						<th>開始</th>
						<th>状態</th>
						<th class="num">合計</th>
						<th>台帳</th>
						<th></th>
					</tr>
				</thead>
				<tbody>
					${rows.map(
						(ticket) =>
							html`<tr>
								<td>#${ticket.no}</td>
								<td>${ticket.tableIds.map((id) => tableOf(id)?.name ?? id).join("・")}</td>
								<td>${guestName(ticket)}</td>
								<td>${ticket.partySize}名</td>
								<td>${clock(ticket.openedMs)}</td>
								<td><span class="chip ${ticket.status}">${TICKET_TEXT[ticket.status]}</span></td>
								<td class="num">${yen(ticket.total)}</td>
								<td>${syncText(ticket)}</td>
								<td>
									${ticket.status === "closed"
										? html`<button type="button" class="btn" data-act="reopen" data-ticket="${ticket.id}">
												会計を取り消す
											</button>`
										: ""}
								</td>
							</tr>`,
					)}
				</tbody>
			</table>
		</div>
	</div>`;
}

function testScreen() {
	const { faults } = state;
	const choice = (name, options) =>
		html`<div class="seg" role="group">
			${options.map(
				([value, label]) =>
					html`<button
						type="button"
						data-act="fault"
						data-name="${name}"
						data-n="${value}"
						${faults[name] === value ? "aria-pressed=true" : ""}>
						${label}
					</button>`,
			)}
		</div>`;
	const isRunning = state.scenarios.some((item) => item.isRunning);
	return html`<div class="page" data-scroll="page">
		<h1>通知・試験</h1>
		<div class="columns">
			<section>
				<h2>着信の試験</h2>
				<p class="muted">電話を受けたときと同じように、番号が入った予約の登録画面を開きます。</p>
				<button type="button" class="btn" data-act="call">09000000000 からの着信</button>
			</section>
			<section>
				<h2>障害の再現</h2>
				<ul class="switches">
					${FAULTS.map(
						([name, label, help]) =>
							html`<li>
								<button
									type="button"
									role="switch"
									aria-checked="${faults[name]}"
									aria-label="${label}"
									data-act="fault"
									data-name="${name}"
									data-on="${faults[name] ? "" : "1"}"></button>
								<div><b>${label}</b><small>${help}</small></div>
							</li>`,
					)}
					<li class="stack">
						<div><b>通信の遅れ</b></div>
						${choice("delayMs", [
							[0, "なし"],
							[5000, "5 秒"],
							[15000, "15 秒"],
						])}
					</li>
					<li class="stack">
						<div><b>レジの時計のずれ</b></div>
						${choice("clockMs", [
							[-600000, "10 分遅れ"],
							[0, "なし"],
							[600000, "10 分進み"],
						])}
					</li>
				</ul>
			</section>
		</div>
		<section>
			<div class="title">
				<h2>適合試験</h2>
				<button type="button" class="btn primary" data-act="all" ${isRunning || !state.connection ? "disabled" : ""}>
					すべて実行する
				</button>
			</div>
			<p class="muted">
				空いている卓を使って、実際に台帳へ予約と伝票を送ります。来店と会計の記録は台帳に残るため、練習用の店舗で実行してください。7
				は 12 分以上かかるため、個別に実行してください。
			</p>
			<ol class="scenarios">
				${state.scenarios.map(
					(item) =>
						html`<li>
							<b class="n">${item.id}</b>
							<div><span>${item.title}</span>${item.result?.text ? html`<small>${item.result.text}</small>` : ""}</div>
							<span class="chip ${item.isRunning ? "paid" : item.result ? (item.result.isOk ? "ok" : "bad") : ""}"
								>${item.isRunning
									? "実行中"
									: item.result
										? item.result.isOk
											? `合格 ${item.result.seconds}秒`
											: "不合格"
										: "未実行"}</span
							>
							<button
								type="button"
								class="btn"
								data-act="scenario"
								data-id="${item.id}"
								${isRunning || !state.connection ? "disabled" : ""}
								aria-label="${item.id} を実行する">
								実行する
							</button>
						</li>`,
				)}
			</ol>
		</section>
		<section>
			<h2>受け取った通知</h2>
			${state.received.length === 0
				? html`<p class="muted">まだありません。台帳で予約を変更すると、ここに並びます。</p>`
				: html`<div class="scroll-x">
						<table>
							<thead>
								<tr>
									<th>時刻</th>
									<th>種類</th>
									<th>内容</th>
									<th>署名</th>
									<th>処理</th>
								</tr>
							</thead>
							<tbody>
								${state.received.slice(0, 30).map(
									(row) =>
										html`<tr>
											<td>${new Date(row.atMs).toLocaleTimeString("ja-JP")}</td>
											<td>${row.type}</td>
											<td>${row.summary}</td>
											<td><span class="chip ${row.problem ? "bad" : "ok"}">${row.problem ?? "OK"}</span></td>
											<td>${row.handled}</td>
										</tr>`,
								)}
							</tbody>
						</table>
					</div>`}
		</section>
		<section>
			<h2>送った伝票（${state.sentCount} 回）</h2>
			${state.sent.length === 0
				? html`<p class="muted">まだありません。</p>`
				: html`<div class="scroll-x">
						<table>
							<thead>
								<tr>
									<th>時刻</th>
									<th>伝票</th>
									<th>状態</th>
									<th>応答</th>
									<th>結果</th>
								</tr>
							</thead>
							<tbody>
								${state.sent.slice(0, 30).map(
									(row) =>
										html`<tr>
											<td>${new Date(row.atMs).toLocaleTimeString("ja-JP")}</td>
											<td>${row.ticketId}</td>
											<td>${row.status}</td>
											<td>${row.http || "接続不可"}</td>
											<td>${row.outcome}</td>
										</tr>`,
								)}
							</tbody>
						</table>
					</div>`}
		</section>
	</div>`;
}

function settingsScreen() {
	const { connection } = state;
	return html`<div class="page narrow" data-scroll="page">
		<h1>設定</h1>
		<section>
			<h2>予約台帳との連携</h2>
			${connection
				? html`<dl>
						<dt>店舗</dt>
						<dd>${connection.store.name}</dd>
						<dt>種類</dt>
						<dd>${connection.environment === "test" ? "練習用の店舗" : "実際の店舗"}</dd>
						<dt>対応していない卓</dt>
						<dd>${connection.unmapped_pos_tables} 卓</dd>
						<dt>台帳</dt>
						<dd>${state.apiUrl}</dd>
						<dt>署名の値</dt>
						<dd>${state.hasWebhookSecret ? "登録済み" : "未登録（通知を受け取れません）"}</dd>
					</dl>`
				: html`<p class="card warn">${state.connectionError ?? "まだ接続していません。"}</p>`}
			<form class="settings" id="connect">
				<label
					>台帳の API の URL<input name="apiUrl" type="url" required value="${state.apiUrl}" placeholder="https://"
				/></label>
				<label>接続キー<input name="key" type="password" required autocomplete="off" placeholder="nbk_" /></label>
				<label
					>通知の署名の値<input name="webhookSecret" type="password" autocomplete="off" placeholder="whsec_"
				/></label>
				<p class="muted">
					接続キーと署名の値は、レジのサーバーだけが持ちます。画面には表示しません。接続し直すと、いまの伝票は消えます。
				</p>
				<button class="btn primary">接続する</button>
			</form>
		</section>
		<section>
			<h2>店舗の台帳に登録する値</h2>
			<dl>
				<dt>通知の送信先</dt>
				<dd>${location.origin}/hook</dd>
				<dt>表示を許可するサイト</dt>
				<dd>${location.origin}</dd>
			</dl>
		</section>
	</div>`;
}

function renderOverlay() {
	const ticket = ui.tableId && liveTicket(ui.tableId);
	if (!ui.dialog || !ticket) {
		if (!modalFrame) $("overlay").innerHTML = "";
		return;
	}
	const bodies = {
		pay: () =>
			html`<header><h2>${tableOf(ui.tableId).name} の会計</h2></header>
				<p class="due"><span>お支払い金額</span><b>${yen(ticket.total)}</b></p>
				<fieldset>
					<legend>お支払い方法</legend>
					<div class="seg big">
						${["現金", "カード", "QR コード"].map(
							(name, i) =>
								html`<label
									><input type="radio" name="method" value="${name}" ${i === 0 ? "checked" : ""} /><span
										>${name}</span
									></label
								>`,
						)}
					</div>
				</fieldset>
				<label class="check"
					><input type="checkbox" id="leaves" checked /><span
						>会計と同時に卓を空ける<small>外すと、退店のボタンを押すまで「会計済み」のまま残ります</small></span
					></label
				>
				<footer>
					<button type="button" class="btn big" data-act="close-dialog">戻る</button
					><button
						type="button"
						class="btn big primary"
						data-act="pay"
						data-ticket="${ticket.id}"
						data-testid="pay-confirm">
						会計を確定する
					</button>
				</footer>`,
		move: () =>
			html`<header><h2>移動先の卓</h2></header>
				<div class="tiles pick">
					${state.tables
						.filter((table) => !liveTicket(table.id))
						.map(
							(table) =>
								html`<button
									type="button"
									class="tile vacant"
									data-act="move"
									data-ticket="${ticket.id}"
									data-table="${table.id}">
									<span class="tile-name">${table.name}</span
									><span class="tile-main free"><small>${table.capacity}名席</small></span>
								</button>`,
						)}
				</div>
				<footer><button type="button" class="btn big" data-act="close-dialog">戻る</button></footer>`,
		void: () =>
			html`<header><h2>伝票 #${ticket.no} を取り消しますか</h2></header>
				<p>注文の内容は残りません。台帳の来店も取り消します。</p>
				<footer>
					<button type="button" class="btn big" data-act="close-dialog">戻る</button
					><button type="button" class="btn big danger" data-act="void" data-ticket="${ticket.id}">
						伝票を取り消す
					</button>
				</footer>`,
	};
	$("overlay").innerHTML = html`<div class="scrim">
		<div class="modal" role="dialog" aria-modal="true">${bodies[ui.dialog]()}</div>
	</div>`;
}

// ---- 操作 ----

const HANDLERS = {
	tab: ({ key }) => {
		ui.tab = key;
		history.replaceState(null, "", `#${key}`);
		document.activeElement?.blur();
	},
	table: ({ id }) => {
		ui.tableId = id && id !== ui.tableId ? id : null;
		ui.isOrdering = false;
		ui.party = Math.min(2, tableOf(ui.tableId)?.capacity ?? 2);
	},
	count: ({ by }) => (ui.party = Math.max(1, Math.min(99, ui.party + Number(by)))),
	order: ({ on }) => (ui.isOrdering = Boolean(on)),
	category: ({ key }) => (ui.category = key),
	open: ({ table, party, reservation }) =>
		run("open", { tableId: table, partySize: Number(party), reservationId: reservation }),
	add: ({ ticket, item, n }) => run("add", { ticketId: ticket, itemId: item, quantity: Number(n ?? 1) }),
	party: ({ ticket, n }) => run("party", { ticketId: ticket, partySize: Number(n) }),
	move: async ({ ticket, table }) => {
		await run("move", { ticketId: ticket, tableId: table });
		ui.tableId = table;
		closeDialog();
	},
	pay: async ({ ticket }) => {
		const method = document.querySelector("input[name=method]:checked").value;
		const leaves = $("leaves").checked;
		closeDialog();
		if ((await run("pay", { ticketId: ticket, method, leaves })) === null && leaves) ui.tableId = null;
		toast("会計を確定しました");
	},
	close: async ({ ticket }) => {
		await run("close", { ticketId: ticket });
		ui.tableId = null;
	},
	reopen: ({ ticket }) => run("reopen", { ticketId: ticket }),
	void: async ({ ticket }) => {
		closeDialog();
		await run("void", { ticketId: ticket });
		ui.tableId = null;
	},
	dialog: ({ kind }) => {
		ui.dialog = kind;
		renderOverlay();
	},
	"close-dialog": closeDialog,
	book: ({ table }) => openModal("予約の登録", "reservation_new", { pos_table_id: table, party_size: ui.party }),
	call: () => openModal("着信: 予約の登録", "reservation_new", { phone: "09000000000" }),
	detail: ({ ticket, reservation }) =>
		openModal(
			"予約の内容",
			"reservation_detail",
			reservation ? { reservation_id: reservation } : { pos_ticket_id: ticket },
		),
	guest: ({ ticket }) => openModal("お客様の情報", "guest", { pos_ticket_id: ticket }),
	"reload-ledger": () => ledgerTab?.open(),
	fault: ({ name, on, n }) => run("fault", { name, value: n === undefined ? Boolean(on) : Number(n) }),
	scenario: ({ id }) => run("scenario", { id: Number(id) }),
	all: async () => {
		for (const item of state.scenarios.filter((row) => !row.isLong)) await run("scenario", { id: item.id });
	},
};
document.addEventListener("click", async (event) => {
	const button = event.target.closest("[data-act]");
	if (!button || button.disabled) return;
	await HANDLERS[button.dataset.act]?.(button.dataset);
	render();
});
document.addEventListener("keydown", (event) => {
	if (event.key === "Escape" && (ui.dialog || modalFrame)) closeDialog();
});
document.addEventListener("submit", async (event) => {
	if (event.target.id !== "connect") return;
	event.preventDefault();
	const { apiUrl, key, webhookSecret } = Object.fromEntries(new FormData(event.target));
	document.activeElement?.blur();
	if ((await run("connect", { apiUrl, key, ...(webhookSecret ? { webhookSecret } : {}) })) !== null || state.connection)
		toast("台帳に接続しました");
	ledgerTab?.close();
	ledgerTab = null;
	render();
});

let seenNote = null;
function announce() {
	const fresh = [];
	for (const note of state.notes) {
		if (note.id === seenNote) break;
		fresh.push(note);
	}
	if (seenNote !== null) for (const note of fresh.reverse()) toast(note.text, note.tone);
	seenNote = state.notes[0]?.id ?? "";
}

let lastSent = 0;
const stream = new EventSource("/api/stream");
stream.onmessage = (event) => {
	state = JSON.parse(event.data);
	ui.isLinked = true;
	announce();
	// 伝票を送った直後に、開いている台帳を読み直してもらう
	if (state.sentCount !== lastSent) ledgerTab?.post({ type: "refresh" });
	lastSent = state.sentCount;
	render();
};
stream.onerror = () => {
	ui.isLinked = false;
	render();
};
setInterval(() => ui.tab === "floor" && !ui.dialog && render(), 30_000);
