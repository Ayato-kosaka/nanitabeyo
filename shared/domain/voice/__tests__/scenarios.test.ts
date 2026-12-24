import test from "node:test";
import assert from "node:assert/strict";
import { SCENARIOS } from "../scenarios";
import { differences, play, show } from "./runScenario";

for (const scenario of SCENARIOS) {
	test(`会話 ${scenario.id} ${scenario.group}: ${scenario.title}`, async () => {
		const played = await play(scenario);
		const problems = differences(scenario, played);
		assert.equal(problems.length, 0, `${problems.join("\n")}\n---\n${show(played)}`);
	});
}
