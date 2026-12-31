import type { VoiceCall, VoiceTurnInput } from "@shared/contracts/voice";
import { cutText } from "@shared/domain/storableText";
import { isApiError } from "../../lib/api";
import { createExternalStore } from "../../lib/externalStore";
import type { VoiceApi } from "./api";
import type { Heard, Listening, Speaking } from "./speech";

export type Phase =
	| "ready"
	| "connecting"
	/** AI が話している */
	| "speaking"
	/** マイクで聞いている */
	| "listening"
	/** 客の言葉を待っている（文字の入力） */
	| "waiting"
	/** 返事を作っている */
	| "thinking"
	| "ended";
export type Problem =
	| "start_failed"
	| "send_failed"
	| "end_failed"
	| "offline"
	| "moved_on"
	/** 音声モデルにつながらない・使ってよい量の上限 */
	| "model_unavailable"
	| "limit_reached"
	| Extract<Heard, { kind: "failed" }>["reason"];
export type ConversationState = {
	phase: Phase;
	call: VoiceCall | null;
	/** 認識の途中の言葉・送っている言葉 */
	pendingText: string;
	problem: Problem | null;
	/** 声で話しているか。false なら文字で入力する */
	isVoice: boolean;
};
type Deps = {
	api: Pick<VoiceApi, "start" | "say" | "end" | "read">;
	speak: (lines: readonly string[]) => Speaking;
	listen: (onInterim: (text: string) => void) => Listening;
	newId: () => string;
	/** 会話が 1 つ進んだ。台帳を読み直す */
	onAdvance: (call: VoiceCall) => void;
};

const INITIAL: ConversationState = { phase: "ready", call: null, pendingText: "", problem: null, isVoice: false };

/**
 * #2194 試用の会話の進行。話す → 聞く → 送る → 返事を話す、を繰り返す。
 *
 * 【設計】予約の中身は持たない。端末が送るのは客の言葉と «どこまで聞いたか» だけで、控え・復唱・仮押さえは
 * サーバーの返事を表示するだけにする。途中で通信が切れても、同じ ID で送り直せば 1 回ぶんしか進まない。
 */
export class Conversation {
	readonly state = createExternalStore<ConversationState>(INITIAL);
	private speaking: Speaking | null = null;
	private listening: Listening | null = null;
	/** 返事が届いていない発話。送り直すときに同じ ID を使う */
	private unsent: VoiceTurnInput | null = null;
	private hasCutIn = false;
	/** 声か文字かを切り替えた・切った後に、前の待ちの続きが動かないようにする */
	private round = 0;

	constructor(private readonly deps: Deps) {}

	async start(callerPhoneE164: string | null, isVoice: boolean): Promise<void> {
		this.silenceAll();
		this.unsent = null;
		this.state.set({ ...INITIAL, phase: "connecting", isVoice });
		const { round } = this;
		try {
			const call = await this.deps.api.start(this.deps.newId(), callerPhoneE164);
			// つながる前に画面を閉じていた。誰も話さない通話を残さない
			if (round !== this.round) return void this.deps.api.end(call.id).catch(() => undefined);
			await this.follow(call);
		} catch (error) {
			if (round !== this.round) return;
			this.patch({ phase: "ready", problem: isOffline(error) ? "offline" : "start_failed" });
		}
	}

	/** 文字で入力した言葉。文は画面で全部読めるので、読み上げの途中でも «さえぎった» とは数えない */
	type(text: string): void {
		const { phase, call } = this.state.get();
		if (!call || !["speaking", "listening", "waiting"].includes(phase) || !text.trim()) return;
		this.silenceAll();
		void this.send({ event: "heard", text: cutText(text.trim(), 500), alternatives: [], cutIn: false });
	}

	/** AI の話を止めて、話し始める */
	cutIn(): void {
		if (this.state.get().phase !== "speaking") return;
		this.hasCutIn = true;
		this.speaking?.stop();
	}

	setVoice(isVoice: boolean): void {
		const { phase } = this.state.get();
		this.patch({ isVoice, problem: null });
		if (phase !== "listening" && phase !== "waiting") return;
		this.silenceAll();
		void this.waitForCaller();
	}

	/** 届かなかった発話を送り直す */
	retry(): void {
		if (this.unsent) void this.send(this.unsent);
	}
	get canRetry(): boolean {
		return this.unsent !== null;
	}

	async hangUp(): Promise<void> {
		const { call, phase } = this.state.get();
		if (!call || phase === "ended") return;
		this.silenceAll();
		this.unsent = null;
		this.patch({ phase: "thinking", problem: null, pendingText: "" });
		try {
			const ended = await this.deps.api.end(call.id);
			this.patch({ call: ended, phase: "ended" });
			this.deps.onAdvance(ended);
		} catch (error) {
			this.patch({ phase: "waiting", isVoice: false, problem: isOffline(error) ? "offline" : "end_failed" });
		}
	}

	/** 画面を閉じた。通話が残っていれば切る（押さえた席を放すため） */
	dispose(): void {
		this.silenceAll();
		const { call, phase } = this.state.get();
		if (call && phase !== "ended") void this.deps.api.end(call.id).catch(() => undefined);
	}

	// ---- 進行 ----

	private async send(event: Omit<VoiceTurnInput, "requestId" | "afterSeq"> & Partial<VoiceTurnInput>): Promise<void> {
		const { call } = this.state.get();
		if (!call) return;
		const round = ++this.round;
		const input: VoiceTurnInput = { requestId: this.deps.newId(), afterSeq: call.turns.length, ...event };
		this.unsent = input;
		this.patch({ phase: "thinking", pendingText: input.text, problem: null });
		try {
			const next = await this.deps.api.say(call.id, input);
			if (round !== this.round) return;
			this.unsent = null;
			await this.follow(next);
		} catch (error) {
			if (round !== this.round) return;
			if (isApiError(error) && error.code === "VOICE_CALL_MOVED_ON") return this.catchUp(call.id);
			this.patch({ phase: "waiting", problem: isOffline(error) ? "offline" : "send_failed" });
		}
	}

	/** 別の画面が同じ通話を進めていた。いまの状態を読み直してから続ける */
	private async catchUp(callId: string): Promise<void> {
		this.unsent = null;
		const call = await this.deps.api.read(callId).catch(() => null);
		this.patch({
			...(call ? { call } : {}),
			phase: call && call.endedMs !== null ? "ended" : "waiting",
			pendingText: "",
			problem: "moved_on",
		});
	}

	private async follow(call: VoiceCall): Promise<void> {
		const round = ++this.round;
		const heard = this.state.get().call?.turns.length ?? 0;
		const { isVoice } = this.state.get();
		const lines = call.turns.slice(heard).flatMap((turn) => (turn.speaker === "ai" ? [turn.speech ?? turn.text] : []));
		this.hasCutIn = false;
		this.patch({ call, pendingText: "", problem: null, phase: isVoice ? "speaking" : "waiting" });
		this.deps.onAdvance(call);
		if (isVoice) {
			this.speaking = this.deps.speak(lines);
			await this.speaking.done;
			this.speaking = null;
			if (round !== this.round) return;
		}
		if (call.endedMs !== null) return this.patch({ phase: "ended" });
		await this.waitForCaller();
	}

	private async waitForCaller(): Promise<void> {
		if (!this.state.get().isVoice) return this.patch({ phase: "waiting" });
		const round = ++this.round;
		this.patch({ phase: "listening" });
		this.listening = this.deps.listen((pendingText) => round === this.round && this.patch({ pendingText }));
		const heard = await this.listening.heard;
		this.listening = null;
		if (round !== this.round || heard.kind === "stopped") return;
		if (heard.kind === "failed") {
			return this.patch({ phase: "waiting", isVoice: false, problem: heard.reason, pendingText: "" });
		}
		const isSilent = heard.kind === "silence";
		await this.send({
			event: isSilent ? "silence" : "heard",
			text: isSilent ? "" : cutText(heard.text, 500),
			alternatives: isSilent ? [] : heard.alternatives,
			cutIn: this.hasCutIn,
		});
	}

	private silenceAll(): void {
		this.round++;
		this.speaking?.stop();
		this.listening?.stop();
		this.speaking = null;
		this.listening = null;
	}

	private patch(next: Partial<ConversationState>): void {
		this.state.set((now) => ({ ...now, ...next }));
	}
}

const isOffline = (error: unknown) => isApiError(error) && error.kind === "offline";
