/**
 * 同じことを言い続ける客。質問ごとの数え方に頼らず、どの場面でも会話が終わりへ進むことを見る。
 */
import test from "node:test";
import assert from "node:assert/strict";
import { SCENARIOS } from "../scenarios";
import { wrongConfirmations } from "./audit";
import { play, show } from "./runScenario";

const SAYS = [
	"はい",
	"いいえ",
	"お昼の12時半",
	"20人",
	"火曜日",
	"ふにゃふにゃ",
	"佐藤です",
	"えびです",
	"7時",
	"4、5人",
];
const TIMES = 9;

test("どの台本のどこからでも、同じことを言い続けられたら、同じ文を 3 回続けて返さない", async () => {
	let calls = 0;
	for (const scenario of SCENARIOS) {
		for (let length = 1; length <= scenario.steps.length; length++) {
			// 場面の数だけ通話があるので、言い方は順に 2 つずつ割り当てる
			for (const say of [SAYS[calls % SAYS.length], SAYS[(calls * 7 + 3) % SAYS.length]]) {
				const before = scenario.steps.slice(0, length).filter((step) => !step.hangup);
				const played = await play({ ...scenario, steps: [...before, ...Array(TIMES).fill({ say })] });
				calls += 1;
				const label = `${scenario.id} の ${length} 言の後に «${say}»\n${show(played)}`;
				const replies = played.replies.slice(before.length).filter((reply) => reply !== "");
				for (let i = 2; i < replies.length; i++) {
					assert.ok(replies[i] !== replies[i - 1] || replies[i] !== replies[i - 2], label);
				}
				assert.deepEqual(wrongConfirmations(played.session, played.writes), [], label);
				const inbox = played.ledger.inbox().map((m) => JSON.stringify([m.kind, m.body, m.phoneE164]));
				for (let i = 1; i < inbox.length; i++) assert.notEqual(inbox[i], inbox[i - 1], label);
			}
		}
	}
	assert.ok(calls > 1_000, `${calls} 通話`);
});
