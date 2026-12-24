import type { VoiceCall, VoiceTurnInput } from "@shared/contracts/voice";
import { afterEach, describe, expect, it, vi } from "vitest";
import { ApiError } from "../../lib/api";
import { Conversation, type Phase } from "./conversation";
import type { Heard } from "./speech";

const callOf = (texts: readonly string[], more: Partial<VoiceCall> = {}): VoiceCall =>
	({
		id: "call",
		endedMs: null,
		turns: texts.map((text, index) => ({
			seq: index + 1,
			speaker: text.startsWith("客") ? "caller" : "ai",
			text,
			speech: null,
			isInterrupted: false,
			atMs: 0,
		})),
		...more,
	}) as VoiceCall;

/** 手で終わらせる約束 */
function manual<T>() {
	let resolve!: (value: T) => void;
	const promise = new Promise<T>((done) => (resolve = done));
	return { promise, resolve };
}

function setUp() {
	const said: VoiceTurnInput[] = [];
	const spoken: (readonly string[])[] = [];
	const hearing: { resolve: (heard: Heard) => void }[] = [];
	const speeches: { resolve: (how: "finished" | "stopped") => void }[] = [];
	let ids = 0;
	const api = {
		start: vi.fn(async () => callOf(["ご用件をどうぞ"])),
		say: vi.fn(async (_id: string, input: VoiceTurnInput) => {
			said.push(input);
			return callOf(["ご用件をどうぞ", `客 ${input.text}`, "何名様ですか"]);
		}),
		end: vi.fn(async () => callOf(["ご用件をどうぞ"], { endedMs: 1 })),
		read: vi.fn(async () => callOf(["ご用件をどうぞ", "客 別の画面", "はい"])),
	};
	const conversation = new Conversation({
		api,
		speak: (lines) => {
			spoken.push(lines);
			const { promise, resolve } = manual<"finished" | "stopped">();
			speeches.push({ resolve });
			return { done: promise, stop: () => resolve("stopped") };
		},
		listen: () => {
			const { promise, resolve } = manual<Heard>();
			hearing.push({ resolve });
			return { heard: promise, stop: () => resolve({ kind: "stopped" }) };
		},
		newId: () => `id-${++ids}`,
		onAdvance: () => undefined,
	});
	const reach = (phase: Phase) => vi.waitFor(() => expect(conversation.state.get().phase).toBe(phase));
	return { conversation, api, said, spoken, hearing, speeches, reach };
}
afterEach(() => vi.restoreAllMocks());

describe("声の会話", () => {
	it("話し終えてから聞き、聞いた言葉を候補ごと送る", async () => {
		const { conversation, said, spoken, hearing, speeches, reach } = setUp();
		void conversation.start(null, true);
		await reach("speaking");
		expect(hearing).toHaveLength(0);
		speeches[0]!.resolve("finished");
		await reach("listening");
		hearing[0]!.resolve({ kind: "heard", text: "7時に", alternatives: ["一時に"] });
		await vi.waitFor(() => expect(spoken).toHaveLength(2));
		expect(said[0]).toMatchObject({
			event: "heard",
			text: "7時に",
			alternatives: ["一時に"],
			cutIn: false,
			afterSeq: 1,
		});
		// 前に話した文は、もう一度読まない
		expect(spoken[1]).toEqual(["何名様ですか"]);
	});

	it("話の途中で止めたら、さえぎったことを伝える", async () => {
		const { conversation, said, hearing, reach } = setUp();
		void conversation.start(null, true);
		await reach("speaking");
		conversation.cutIn();
		await reach("listening");
		hearing[0]!.resolve({ kind: "heard", text: "予約です", alternatives: [] });
		await vi.waitFor(() => expect(said).toHaveLength(1));
		expect(said[0]!.cutIn).toBe(true);
	});

	it("黙っていたら、黙っていたと送る。マイクが使えなければ文字に切り替える", async () => {
		const { conversation, said, hearing, speeches, reach } = setUp();
		void conversation.start(null, true);
		await reach("speaking");
		speeches[0]!.resolve("finished");
		await reach("listening");
		hearing[0]!.resolve({ kind: "silence" });
		await vi.waitFor(() => expect(said).toHaveLength(1));
		expect(said[0]).toMatchObject({ event: "silence", text: "" });
		await reach("speaking");
		speeches[1]!.resolve("finished");
		await reach("listening");
		hearing[1]!.resolve({ kind: "failed", reason: "blocked" });
		await reach("waiting");
		expect(conversation.state.get()).toMatchObject({ isVoice: false, problem: "blocked" });
	});
});

describe("文字の会話", () => {
	it("届かなかった発話は、同じ ID で送り直す", async () => {
		const { conversation, api, said, reach } = setUp();
		await conversation.start("+819000001234", false);
		api.say.mockImplementationOnce(async (_id, input) => {
			said.push(input);
			throw new ApiError({ kind: "offline" });
		});
		conversation.type("7時に3人");
		await vi.waitFor(() => expect(conversation.state.get().problem).toBe("offline"));
		expect(conversation.state.get().pendingText).toBe("7時に3人");
		conversation.retry();
		await vi.waitFor(() => expect(conversation.state.get().call!.turns).toHaveLength(3));
		expect(said.map(({ requestId }) => requestId)).toEqual([said[0]!.requestId, said[0]!.requestId]);
		await reach("waiting");
	});

	it("別の画面が先に進めていたら、読み直して続ける", async () => {
		const { conversation, api } = setUp();
		await conversation.start(null, false);
		api.say.mockRejectedValueOnce(new ApiError({ kind: "conflict", code: "VOICE_CALL_MOVED_ON" }));
		conversation.type("3人");
		await vi.waitFor(() => expect(conversation.state.get().problem).toBe("moved_on"));
		expect(conversation.state.get().call!.turns).toHaveLength(3);
	});

	it("つながる前に画面を閉じたら、つながった通話を切る", async () => {
		const { conversation, api } = setUp();
		const starting = conversation.start(null, true);
		conversation.dispose();
		await starting;
		expect(api.end).toHaveBeenCalledTimes(1);
		expect(conversation.state.get().call).toBeNull();
	});

	it("切れなかったときは、もう一度切れる", async () => {
		const { conversation, api } = setUp();
		await conversation.start(null, false);
		api.end.mockRejectedValueOnce(new ApiError({ kind: "server" }));
		await conversation.hangUp();
		expect(conversation.state.get()).toMatchObject({ phase: "waiting", problem: "end_failed" });
		expect(conversation.canRetry).toBe(false);
		await conversation.hangUp();
		expect(conversation.state.get().phase).toBe("ended");
	});

	it("画面を閉じたら切る。終わった通話は切り直さない", async () => {
		const { conversation, api } = setUp();
		await conversation.start(null, false);
		await conversation.hangUp();
		conversation.dispose();
		expect(api.end).toHaveBeenCalledTimes(1);
		await conversation.start(null, false);
		conversation.dispose();
		expect(api.end).toHaveBeenCalledTimes(2);
	});
});
