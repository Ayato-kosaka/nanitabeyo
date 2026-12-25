import { describe, expect, it, vi } from "vitest";
import { hm, phone, play } from "../testing";
import { availabilityGrid } from "../availability/grid";
import { Computer, type Port } from "./computer";
import { runTask, type Request, type Response } from "./tasks";

const { state } = play([phone("a", "19:00")]);
const nowMs = hm("17:00");
const ask = (partySize: number): [{ nowMs: number; partySize: number }] => [{ nowMs, partySize }];

/** 手で答えを返せる、別スレッドの代わり */
function fakePort() {
	const requests: Request[] = [];
	const port: Port = {
		postMessage: (request: Request) => void requests.push(structuredClone(request)),
		terminate: vi.fn(),
		onmessage: null,
		onerror: null,
	};
	let known = state;
	return {
		port,
		requests,
		answer: (isOk = true) => {
			const { id, task, args, state: next } = requests.at(-1)!;
			known = next ?? known;
			const data: Response = isOk ? { id, ok: true, result: runTask(task, known, args as never) } : { id, ok: false };
			port.onmessage!.call(port as Worker, { data } as MessageEvent);
		},
	};
}

describe("別のスレッドでの計算", () => {
	it("同じ台帳は 1 回だけ渡し、計算中に変わった条件は最後の 1 つだけを計算する", () => {
		const fake = fakePort();
		const computer = new Computer(() => fake.port);
		const done = vi.fn();
		for (const partySize of [2, 3, 4])
			computer.run("availability", state, ask(partySize), (grid) => done(partySize, grid));
		expect(fake.requests).toHaveLength(1);
		fake.answer();
		fake.answer();
		expect(fake.requests.map((request) => [request.args[0], !!request.state])).toEqual([
			[{ nowMs, partySize: 2 }, true],
			[{ nowMs, partySize: 4 }, false],
		]);
		expect(done.mock.calls.map(([partySize]) => partySize)).toEqual([2, 4]);
		expect(done.mock.calls[1]![1]).toEqual(availabilityGrid(state, { nowMs, partySize: 4 }));
	});

	it.each([
		[
			"開けない",
			() => {
				throw new Error("no worker");
			},
		],
		[
			"読み込めない",
			() => {
				const { port } = fakePort();
				setTimeout(() => port.onerror!.call(port as Worker, new Event("error") as ErrorEvent), 0);
				return port;
			},
		],
		[
			"計算に失敗した",
			() => {
				const fake = fakePort();
				setTimeout(() => fake.answer(false), 0);
				return fake.port;
			},
		],
	])("別のスレッドを%sときは、画面側で計算する", async (_, open) => {
		const computer = new Computer(open);
		const grid = await new Promise((resolve) => computer.run("availability", state, ask(2), resolve));
		expect(grid).toEqual(availabilityGrid(state, { nowMs, partySize: 2 }));
	});
});
