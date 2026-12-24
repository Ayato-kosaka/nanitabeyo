/**
 * 台本を «どこで切れても» 流す。電話は、いつ切れてもおかしくない。
 */
import test from "node:test";
import assert from "node:assert/strict";
import { SCENARIOS } from "../scenarios";
import { wrongConfirmations } from "./audit";
import { play, show } from "./runScenario";

test("どの台本のどこで切れても、誤った確定は 0 件。書いたものは全部を流したときの範囲に収まる", async () => {
	let calls = 0;
	for (const scenario of SCENARIOS) {
		const whole = await play(scenario);
		const allowed = new Set(whole.writes.map((w) => JSON.stringify([w.kind, w.booking, w.reservationId])));
		for (let length = 0; length < scenario.steps.length; length++) {
			const played = await play({ ...scenario, steps: [...scenario.steps.slice(0, length), { hangup: true }] });
			calls += 1;
			const label = `${scenario.id} を ${length} 言で切る\n${show(played)}`;
			assert.deepEqual(wrongConfirmations(played.session, played.writes), [], label);
			for (const write of played.writes) {
				assert.ok(allowed.has(JSON.stringify([write.kind, write.booking, write.reservationId])), label);
			}
			assert.equal(played.session.isEnded, true, label);
			assert.equal(played.session.hold, null, label);
			// 台帳に届かないあいだは手放せない。期限で消える
			if (scenario.downFrom === undefined) assert.deepEqual(played.ledger.holds(), [], `${label}\n仮押さえが残った`);
		}
	}
	assert.ok(calls > 400, `${calls} 通話`);
});

test("予約の途中で切れたら、必ず受付箱に番号つきで残る", async () => {
	for (const id of ["01", "03", "31", "39", "45"]) {
		const scenario = SCENARIOS.find((s) => s.id === id)!;
		const played = await play({ ...scenario, steps: [scenario.steps[0], { hangup: true }] });
		const [message] = played.ledger.inbox();
		assert.equal(message?.kind, "dropped", show(played));
		assert.equal(message.phoneE164, "+819000001234");
	}
});
