import { describe, expect, it, vi } from "vitest";
import { Player } from "./live-line";

vi.mock("./mic-worklet.js?url", () => ({ default: "mic-worklet.js" }));

type Source = EventTarget & { startsAt: number; start: (at: number) => void; stop: () => void };

function setUp() {
	const sources: Source[] = [];
	const audio = {
		currentTime: 10,
		destination: {},
		createBuffer: (_channels: number, length: number, rate: number) => ({
			duration: length / rate,
			copyToChannel: () => undefined,
		}),
		createBufferSource: () => {
			const source: Source = Object.assign(new EventTarget(), {
				startsAt: 0,
				connect: () => undefined,
				start: (at: number) => void (source.startsAt = at),
				stop: () => void queueMicrotask(() => source.dispatchEvent(new Event("ended"))),
			});
			sources.push(source);
			return source;
		},
	};
	const speaking: boolean[] = [];
	const played: unknown[] = [];
	const player = new Player(
		audio as unknown as AudioContext,
		(isSpeaking) => speaking.push(isSpeaking),
		(payload) => played.push(payload),
	);
	const finish = (index: number) => sources[index]!.dispatchEvent(new Event("ended"));
	return { player, sources, speaking, played, finish };
}
const FRAME = new ArrayBuffer(960);

describe("届いた声を流す", () => {
	it("隙間なくつなぎ、流し終えてから «ここまで» を返す", () => {
		const { player, sources, speaking, played, finish } = setUp();
		player.play(FRAME);
		player.play(FRAME);
		player.mark("1");
		expect(sources[1]!.startsAt - sources[0]!.startsAt).toBeCloseTo(0.02);
		finish(0);
		expect(played).toEqual([]);
		finish(1);
		expect(played).toEqual(["1"]);
		expect(speaking).toEqual([true, false]);
	});

	it("さえぎられて捨てた声は、«聞かせた» と返さない", async () => {
		const { player, speaking, played } = setUp();
		player.play(FRAME);
		player.mark("1");
		player.play(FRAME);
		player.mark("2");
		player.clear();
		await Promise.resolve();
		expect(played).toEqual([]);
		expect(speaking).toEqual([true, false]);
	});

	it("流すものが無ければ、すぐに返す", () => {
		const { player, played } = setUp();
		player.mark("1");
		expect(played).toEqual(["1"]);
	});
});
