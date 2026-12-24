import { existsSync, readFileSync } from "node:fs";
import { readFile } from "node:fs/promises";
import { createServer } from "node:http";
import path from "node:path";
import { timingSafeEqual } from "node:crypto";
import { LedgerClient } from "./lib/ledger.mjs";
import { MENU, STAFF } from "./lib/menu.mjs";
import { explain, Pos } from "./lib/pos.mjs";
import { runScenario, SCENARIOS } from "./lib/scenarios.mjs";

const HERE = import.meta.dirname;
const PUBLIC = path.join(HERE, "public");
const TYPES = { ".html": "text/html", ".js": "text/javascript", ".css": "text/css", ".svg": "image/svg+xml" };
const MAX_BODY = 1_000_000;

/** 再現できる障害。画面の「通知・試験」で切り替える */
const faults = {
	delayMs: 0,
	clockMs: 0,
	isCut: false,
	isFailing: false,
	sendsTwice: false,
	swapsOrder: false,
	hasWrongSecret: false,
	rejectsWebhook: false,
	hasOddNames: false,
};
const pos = new Pos(new LedgerClient(faults), faults);
const results = {};
let running = null;

const localFile = path.join(HERE, ".local.json");
const saved = existsSync(localFile) ? JSON.parse(readFileSync(localFile, "utf8")) : {};
const settings = {
	apiUrl: process.env.LEDGER_API_URL ?? saved.apiUrl ?? "",
	key: process.env.LEDGER_KEY ?? saved.key ?? "",
	webhookSecret: process.env.LEDGER_WEBHOOK_SECRET ?? saved.webhookSecret ?? "",
};
pos.otherKey = process.env.LEDGER_OTHER_KEY ?? saved.otherKey;

const json = (response, status, body) => {
	response.writeHead(status, { "content-type": "application/json; charset=utf-8", "cache-control": "no-store" });
	response.end(JSON.stringify(body));
};
async function readBody(request) {
	const chunks = [];
	let size = 0;
	for await (const chunk of request) {
		size += chunk.length;
		if (size > MAX_BODY) throw new Error("本文が大きすぎます");
		chunks.push(chunk);
	}
	return Buffer.concat(chunks).toString("utf8");
}
const view = () => ({
	...pos.view(),
	apiUrl: pos.ledger.settings.apiUrl,
	menu: MENU,
	staff: STAFF,
	scenarios: SCENARIOS.map(({ id, title, isLong = false }) => ({
		id,
		title,
		isLong,
		isRunning: running === id,
		result: results[id] ?? null,
	})),
});

const ACTIONS = {
	open: ({ tableId, partySize, reservationId }) => void pos.open({ tableId, partySize, reservationId }),
	add: ({ ticketId, itemId, quantity }) => pos.addItem(ticketId, itemId, quantity),
	party: ({ ticketId, partySize }) => void pos.setParty(ticketId, partySize),
	move: ({ ticketId, tableId }) => pos.move(ticketId, tableId),
	// 会計は、台帳の返事を待たずに終わる
	pay: ({ ticketId, method, leaves }) => void pos.pay(ticketId, { method, leaves }),
	close: ({ ticketId }) => void pos.close(ticketId),
	reopen: ({ ticketId }) => void pos.reopen(ticketId),
	void: ({ ticketId }) => void pos.void(ticketId),
	staff: ({ staffId }) => {
		if (STAFF.some((item) => item.id === staffId)) pos.staffId = staffId;
		pos.changed();
	},
	fault: ({ name, value }) => {
		if (!(name in faults) || typeof faults[name] !== typeof value) throw new Error("知らない設定です");
		const wasCut = faults.isCut || faults.isFailing;
		faults[name] = value;
		if (wasCut && !faults.isCut && !faults.isFailing) {
			void pos.flushAll();
			void pos.catchUp();
		}
		if (name === "hasOddNames") void pos.sendTables();
		pos.changed();
	},
	refresh: () => pos.catchUp().then(() => pos.refreshTables()),
	connect: async ({ apiUrl, key, webhookSecret }) => {
		const isConnected = await pos.connect({ apiUrl, key, webhookSecret });
		if (!isConnected) throw new Error(pos.connectionError ?? "接続できませんでした");
	},
	launch: async ({ view: target, params }) => {
		const { status, body } = await pos.launch({ view: target, params });
		if (status !== 201) throw new Error(explain(status, body));
		return { url: body.launch_url };
	},
	scenario: async ({ id }) => {
		if (running !== null) throw new Error("ほかの試験を実行しています");
		running = id;
		delete results[id];
		pos.changed();
		const done = runScenario(pos, id).then((result) => {
			running = null;
			results[id] = result;
			pos.changed();
		});
		// 12 分の試験は、通信が先に切れる。結果は画面の状態で見る
		if (!SCENARIOS.find((item) => item.id === id)?.isLong) await done;
		return results[id] ?? null;
	},
};

/** 公開の環境では、画面と操作にパスワードを付ける。通知の受け口は署名で守る */
function isAllowed(request) {
	const password = process.env.MOCK_POS_PASSWORD;
	if (!password) return true;
	const given = Buffer.from((request.headers.authorization ?? "").replace(/^Basic /, ""), "base64").toString();
	const actual = Buffer.from(given.slice(given.indexOf(":") + 1));
	const expected = Buffer.from(password);
	return actual.length === expected.length && timingSafeEqual(actual, expected);
}

function stream(request, response) {
	response.writeHead(200, {
		"content-type": "text/event-stream",
		"cache-control": "no-store",
		connection: "keep-alive",
		"x-accel-buffering": "no",
	});
	let timer = null;
	const send = () => {
		timer = null;
		response.write(`data: ${JSON.stringify(view())}\n\n`);
	};
	const stop = pos.onChange(() => (timer ??= setTimeout(send, 40)));
	const beat = setInterval(() => response.write(": \n\n"), 20_000);
	send();
	request.on("close", () => {
		stop();
		clearTimeout(timer);
		clearInterval(beat);
	});
}

const server = createServer(async (request, response) => {
	const url = new URL(request.url, "http://mock-pos");
	try {
		if (request.method === "POST" && url.pathname === "/hook") {
			response.writeHead(pos.receive(request.headers, await readBody(request))).end();
			return;
		}
		if (!isAllowed(request)) {
			response.writeHead(401, { "www-authenticate": 'Basic realm="mock-pos"' }).end();
			return;
		}
		if (url.pathname === "/api/stream") return stream(request, response);
		if (url.pathname === "/api/state") return json(response, 200, view());
		if (request.method === "POST" && url.pathname === "/api/action") {
			// ほかのサイトのページから操作されないように
			if (request.headers.origin && new URL(request.headers.origin).host !== request.headers.host) {
				return json(response, 403, { error: "このサイトからは操作できません" });
			}
			const { type, ...input } = JSON.parse(await readBody(request));
			if (!Object.hasOwn(ACTIONS, type)) return json(response, 400, { error: "知らない操作です" });
			try {
				return json(response, 200, { data: (await ACTIONS[type](input)) ?? null });
			} catch (error) {
				return json(response, 400, { error: error instanceof Error ? error.message : "処理できませんでした" });
			}
		}
		const file = path.join(PUBLIC, url.pathname === "/" ? "index.html" : path.normalize(url.pathname));
		const type = TYPES[path.extname(file)];
		if (request.method !== "GET" || !type || !file.startsWith(PUBLIC + path.sep) || !existsSync(file)) {
			response.writeHead(404).end();
			return;
		}
		response.writeHead(200, { "content-type": `${type}; charset=utf-8`, "cache-control": "no-cache" });
		response.end(await readFile(file));
	} catch {
		if (!response.headersSent) response.writeHead(400);
		response.end();
	}
});
// 1 つの伝票の失敗で、ほかの卓の会計を止めない
process.on("unhandledRejection", (error) =>
	pos.note(error instanceof Error ? error.message : "処理できませんでした", "danger"),
);

const port = Number(process.env.PORT ?? 5392);
server.listen(port, process.env.HOST, () => {
	console.log(`模擬の POS: http://127.0.0.1:${port}（通知の送信先: http://localhost:${port}/hook）`);
	if (settings.apiUrl && settings.key) void pos.connect(settings);
	else console.log("台帳につながっていません。画面の「設定」で接続キーを登録してください");
});
