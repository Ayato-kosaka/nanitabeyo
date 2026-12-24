import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

type Status = "SUBSCRIBED" | "CLOSED" | "CHANNEL_ERROR";
const fake = vi.hoisted(() => ({
	hasSupabase: true,
	session: { status: "signed_in", via: "supabase", userId: "u1" } as object,
	channels: [] as { topic: string; options: unknown; fire: () => void; status: (status: Status) => void }[],
	removed: 0,
	setAuth: 0,
}));
vi.mock("../lib/env", () => ({
	get hasSupabase() {
		return fake.hasSupabase;
	},
}));
vi.mock("../lib/session", () => ({ getSessionState: () => fake.session }));
vi.mock("../lib/session/supabase", () => ({
	supabase: () =>
		Promise.resolve({
			realtime: { setAuth: () => Promise.resolve(void fake.setAuth++) },
			removeChannel: () => void fake.removed++,
			channel: (topic: string, options: unknown) => {
				const entry = { topic, options, fire: () => {}, status: (_: Status) => {} };
				fake.channels.push(entry);
				const channel = {
					on: (_type: string, _filter: object, handler: () => void) => {
						entry.fire = handler;
						return channel;
					},
					subscribe: (handler: (status: Status) => void) => {
						entry.status = handler;
						return channel;
					},
				};
				return channel;
			},
		}),
}));
const { listenToLedger } = await import("./ledgerSignal");

let stop: () => void;
const listener = vi.fn();
const start = async () => {
	stop = listenToLedger("s1", listener);
	await vi.advanceTimersByTimeAsync(0);
};
beforeEach(() => {
	vi.useFakeTimers();
	Object.assign(fake, {
		hasSupabase: true,
		session: { status: "signed_in", via: "supabase", userId: "u1" },
		channels: [],
		removed: 0,
		setAuth: 0,
	});
	listener.mockReset();
});
afterEach(() => {
	stop();
	vi.useRealTimers();
});

describe("台帳の合図", () => {
	it("設定の無い環境では、10 秒ごとに取りに行く", async () => {
		fake.hasSupabase = false;
		await start();
		await vi.advanceTimersByTimeAsync(35_000);
		expect(listener).toHaveBeenCalledTimes(3);
		expect(fake.channels).toHaveLength(0);
	});

	it("チャンネルに入ったら合図だけで動き、切れている間は 10 秒ごとに戻る", async () => {
		await start();
		const [channel] = fake.channels;
		expect([channel!.topic, channel!.options]).toEqual(["ledger:s1", { config: { private: true } }]);
		channel!.status("SUBSCRIBED");
		expect(listener).toHaveBeenCalledTimes(1);
		await vi.advanceTimersByTimeAsync(60_000);
		expect(listener).toHaveBeenCalledTimes(1);
		channel!.fire();
		expect(listener).toHaveBeenCalledTimes(2);

		channel!.status("CHANNEL_ERROR");
		await vi.advanceTimersByTimeAsync(20_000);
		expect(listener).toHaveBeenCalledTimes(4);
		// 通信の失敗は部品が自分で入り直す
		expect(fake.channels).toHaveLength(1);
		channel!.status("CLOSED");
		await vi.advanceTimersByTimeAsync(30_000);
		expect(fake.channels).toHaveLength(2);
		expect(fake.setAuth).toBe(2);
	});

	it("共用端末は、端末の ID の付いたチャンネルに入る。閉じたら抜ける", async () => {
		fake.session = { status: "signed_in", via: "device", userId: "d1" };
		await start();
		expect(fake.channels[0]!.topic).toBe("ledger:s1:d1");
		stop();
		expect(fake.removed).toBe(1);
		fake.channels[0]!.status("CLOSED");
		await vi.advanceTimersByTimeAsync(60_000);
		expect(fake.channels).toHaveLength(1);
		expect(listener).not.toHaveBeenCalled();
	});
});
