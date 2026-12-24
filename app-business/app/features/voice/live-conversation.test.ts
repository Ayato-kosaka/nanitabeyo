import type { VoiceCall } from "@shared/contracts/voice";
import { describe, expect, it, vi } from "vitest";
import { ApiError } from "../../lib/api";
import type { Phase } from "./conversation";
import { LiveConversation } from "./live-conversation";
import type { LineEvents, MicrophoneFailure } from "./live-line";

const callOf = (turnCount: number, endedMs: number | null = null) =>
	({ id: "id-1", endedMs, turns: Array.from({ length: turnCount }, (_, seq) => ({ seq })) }) as unknown as VoiceCall;

function setUp(microphoneFailure?: MicrophoneFailure) {
	let events!: LineEvents;
	let call = callOf(0);
	const line = { close: vi.fn(() => events.onClose()) };
	const microphone = {
		close: vi.fn(),
		connect: vi.fn((_ticket: unknown, given: LineEvents) => {
			events = given;
			return line;
		}),
	};
	const api = {
		startLive: vi.fn(async () => ({ url: "wss://api.test/line/id-1", ticket: "t" })),
		read: vi.fn(async () => call),
		end: vi.fn(async () => callOf(2, 9)),
	};
	const onAdvance = vi.fn();
	const conversation = new LiveConversation({
		api,
		openMicrophone: async () => microphoneFailure ?? microphone,
		newId: () => "id-1",
		onAdvance,
		waitMs: 1,
	});
	const reach = (phase: Phase) => vi.waitFor(() => expect(conversation.state.get().phase).toBe(phase));
	return {
		conversation,
		api,
		line,
		microphone,
		onAdvance,
		reach,
		on: () => events,
		serve: (next: VoiceCall) => (call = next),
	};
}

describe("音声モデルとの通話", () => {
	it("話すたびに記録を読み直し、切れたら終わりの記録がそろうまで待つ", async () => {
		const { conversation, api, on, serve, reach, onAdvance } = setUp();
		await conversation.start("+819000001234");
		expect(api.startLive).toHaveBeenCalledWith("id-1", "+819000001234");
		on().onSpeaking(true);
		await reach("speaking");
		on().onSpeaking(false);
		await reach("listening");
		serve(callOf(2));
		on().onAdvance();
		await vi.waitFor(() => expect(conversation.state.get().call?.turns).toHaveLength(2));
		expect(onAdvance).toHaveBeenCalled();
		on().onClose();
		await reach("thinking");
		serve(callOf(3, 5));
		await reach("ended");
		expect(conversation.state.get().call?.turns).toHaveLength(3);
		expect(api.end).not.toHaveBeenCalled();
	});

	it("切ったのにサーバーで終わっていなければ、画面から終える（押さえた席を残さない）", async () => {
		const { conversation, api, reach, line } = setUp();
		await conversation.start(null);
		void conversation.hangUp();
		expect(line.close).toHaveBeenCalled();
		await reach("ended");
		expect(api.end).toHaveBeenCalledWith("id-1");
	});

	it("マイクが使えなければ、通話を始めない", async () => {
		const { conversation, api } = setUp("blocked");
		await conversation.start(null);
		expect(conversation.state.get()).toMatchObject({ phase: "ready", problem: "blocked" });
		expect(api.startLive).not.toHaveBeenCalled();
	});

	it("上限で断られたら、理由を見せてマイクを放す", async () => {
		const { conversation, api, microphone } = setUp();
		api.startLive.mockRejectedValueOnce(new ApiError({ kind: "conflict", code: "VOICE_LIMIT_REACHED" }));
		await conversation.start(null);
		expect(conversation.state.get()).toMatchObject({ phase: "ready", problem: "limit_reached" });
		expect(microphone.close).toHaveBeenCalled();
	});

	it("つながる前に画面を閉じたら、できた通話を切る", async () => {
		const { conversation, api, microphone } = setUp();
		let open!: (ticket: { url: string; ticket: string }) => void;
		api.startLive.mockReturnValueOnce(new Promise((resolve) => (open = resolve)));
		const starting = conversation.start(null);
		await vi.waitFor(() => expect(api.startLive).toHaveBeenCalled());
		conversation.dispose();
		open({ url: "wss://api.test", ticket: "t" });
		await starting;
		expect(microphone.close).toHaveBeenCalled();
		expect(api.end).toHaveBeenCalledWith("id-1");
	});
});
