/**
 * 手元の台帳（scripts/local-business/api.sh）に、この模擬の POS をつなぐ。
 * 使い方: node mock-pos/scripts/connect-local.mjs <api.sh が書き出した JSON> [模擬の POS の番号]
 *
 * 本物の環境では使わない。店舗が台帳の「設定 > レジ（POS）」で行う操作を、手元の試験用のログインで代わりに行う。
 */
import { readFileSync, writeFileSync } from "node:fs";
import path from "node:path";

const [file, port = "5392"] = process.argv.slice(2);
if (!file) {
	console.error("api.sh が書き出した JSON のパスを渡してください");
	process.exit(1);
}
const { apiBaseUrl, stores, tokens } = JSON.parse(readFileSync(file, "utf8"));
if (!["localhost", "127.0.0.1"].includes(new URL(apiBaseUrl).hostname)) {
	console.error("手元の台帳にだけ使えます");
	process.exit(1);
}
const SCOPES = [
	"reservations:read",
	"tables:write",
	"guest.phone:read",
	"guest.notes:read",
	"tickets:write",
	"embed:launch",
];

async function call(method, storeId, rest, body) {
	const response = await fetch(`${apiBaseUrl}/v1/business/stores/${storeId}/pos-connection${rest}`, {
		method,
		headers: { authorization: `Bearer ${tokens.owner}`, "content-type": "application/json" },
		body: body && JSON.stringify(body),
	});
	const text = await response.text();
	if (!response.ok) throw new Error(`${method} ${rest || "/"}: ${response.status} ${text.slice(0, 200)}`);
	const json = text ? JSON.parse(text) : null;
	return json && "data" in json ? json.data : json;
}
async function connect(storeId, extra = {}) {
	const before = await call("GET", storeId, "");
	if (before.connection) await call("DELETE", storeId, "");
	await call("POST", storeId, "", { name: "見本レジ" });
	await call("PATCH", storeId, "", extra);
	const { secret } = await call("POST", storeId, "/keys", { name: "見本レジ", scopes: SCOPES });
	return secret;
}

const [store, other] = stores;
const key = await connect(store.id, {
	webhookUrl: `http://localhost:${port}/hook`,
	embedOrigins: [`http://127.0.0.1:${port}`],
});
const otherKey = other ? await connect(other.id) : undefined;
const { secret: webhookSecret } = await call("POST", store.id, "/webhook-secret");
const target = path.join(import.meta.dirname, "../.local.json");
writeFileSync(target, JSON.stringify({ apiUrl: apiBaseUrl, key, webhookSecret, otherKey }, null, "\t"), {
	mode: 0o600,
});
console.log(`「${store.name}」につなぎました。node mock-pos/server.mjs で起動してください`);
