import assert from "node:assert/strict";
import { test } from "node:test";
import { findProblem, sign } from "../lib/webhook.mjs";

const secret = "whsec_MDEyMzQ1Njc4OWFiY2RlZjAxMjM0NTY3ODlhYmNkZWY=";
const body = '{"id":"evt_01","type":"reservation.changed"}';
const headers = {
	"webhook-id": "evt_01",
	"webhook-timestamp": "1798279200",
	"webhook-signature": "v1,V28emA8LIW2bza/JC8JOmgH8Ixy05YQt6OOgOLLwoMw=",
};
const nowMs = 1798279200_000;

test("署名は、公開している計算例と同じ値になる", () => {
	assert.equal(sign(secret, "evt_01", 1798279200, body), headers["webhook-signature"]);
	assert.equal(findProblem({ secret, headers, body, nowMs }), null);
});

test("本文の書き換え・別の秘密・5 分を超える時刻のずれは受け取らない", () => {
	assert.match(findProblem({ secret, headers, body: `${body} `, nowMs }), /一致しません/);
	assert.match(findProblem({ secret: "whsec_b3RoZXI=", headers, body, nowMs }), /一致しません/);
	assert.match(findProblem({ secret, headers, body, nowMs: nowMs + 301_000 }), /ずれています/);
	assert.match(findProblem({ secret, headers: {}, body, nowMs }), /ありません/);
});

test("署名の値を入れ替えている間は、並んだ署名のどれかが合えばよい", () => {
	const both = { ...headers, "webhook-signature": `v1,AAAA ${headers["webhook-signature"]}` };
	assert.equal(findProblem({ secret, headers: both, body, nowMs }), null);
});
