import { createHmac, timingSafeEqual } from "node:crypto";

const MAX_SKEW_SECONDS = 5 * 60;

/** Standard Webhooks v1 の署名 */
export function sign(secret, id, timestamp, body) {
	const key = Buffer.from(secret.replace(/^whsec_/, ""), "base64");
	return `v1,${createHmac("sha256", key).update(`${id}.${timestamp}.${body}`).digest("base64")}`;
}

/** 届いた通知が台帳からのものか。問題が無ければ null、あれば理由 */
export function findProblem({ secret, headers, body, nowMs = Date.now() }) {
	const id = headers["webhook-id"];
	const timestamp = Number(headers["webhook-timestamp"]);
	const given = String(headers["webhook-signature"] ?? "").split(" ");
	if (!secret) return "署名の値が設定されていません";
	if (!id || !Number.isFinite(timestamp)) return "署名の情報がありません";
	if (Math.abs(nowMs / 1000 - timestamp) > MAX_SKEW_SECONDS) return "時刻が 5 分以上ずれています";
	const expected = Buffer.from(sign(secret, id, timestamp, body));
	const isValid = given.some((item) => {
		const actual = Buffer.from(item);
		return actual.length === expected.length && timingSafeEqual(actual, expected);
	});
	return isValid ? null : "署名が一致しません";
}
