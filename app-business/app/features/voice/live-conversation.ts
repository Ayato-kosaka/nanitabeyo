import type { VoiceCall } from "@shared/contracts/voice";
import { isApiError } from "../../lib/api";
import { createExternalStore } from "../../lib/externalStore";
import type { VoiceApi } from "./api";
import type { ConversationState, Problem } from "./conversation";
import type { Line, LineEvents, Microphone, MicrophoneFailure } from "./live-line";

type Deps = {
	api: Pick<VoiceApi, "startLive" | "read" | "end">;
	openMicrophone: () => Promise<Microphone | MicrophoneFailure>;
	newId: () => string;
	onAdvance: (call: VoiceCall) => void;
	/** 終わった通話の記録がそろうのを待つ間隔 */
	waitMs?: number;
};
const INITIAL: ConversationState = { phase: "ready", call: null, pendingText: "", problem: null, isVoice: true };
const MAX_READS = 12;

/**
 * #2194 音声モデルとの通話の進行。会話を進めるのはサーバーで、ここは線をつなぎ、いまの記録を表示する。
 */
export class LiveConversation {
	readonly state = createExternalStore<ConversationState>(INITIAL);
	private line: Line | null = null;
	private round = 0;
	private callId: string | null = null;
	private isReading = false;
	private isStale = false;

	constructor(private readonly deps: Deps) {}

	async start(callerPhoneE164: string | null): Promise<void> {
		const round = ++this.round;
		this.state.set({ ...INITIAL, phase: "connecting" });
		const microphone = await this.deps.openMicrophone();
		if (typeof microphone === "string") return this.fail(round, microphone);
		if (round !== this.round) return microphone.close();
		try {
			const id = this.deps.newId();
			const ticket = await this.deps.api.startLive(id, callerPhoneE164);
			if (round !== this.round) {
				microphone.close();
				return void this.deps.api.end(id).catch(() => undefined);
			}
			this.callId = id;
			this.line = microphone.connect(ticket, this.eventsOf(round));
			void this.refresh(round);
		} catch (error) {
			microphone.close();
			this.fail(round, problemOf(error));
		}
	}

	async hangUp(): Promise<void> {
		const { phase } = this.state.get();
		if (!this.line || phase === "ended") return;
		this.patch({ phase: "thinking" });
		this.line.close();
	}

	dispose(): void {
		this.round += 1;
		this.line?.close();
		this.line = null;
	}

	private eventsOf(round: number): LineEvents {
		const during = (run: () => void) => () => {
			if (round === this.round) run();
		};
		return {
			onAdvance: during(() => void this.refresh(round)),
			onSpeaking: (isSpeaking) => {
				if (round !== this.round || this.state.get().phase === "thinking") return;
				this.patch({ phase: isSpeaking ? "speaking" : "listening" });
			},
			onUnavailable: during(() => this.patch({ problem: "model_unavailable" })),
			onClose: during(() => void this.finish(round)),
		};
	}

	/** 続けて何度進んでも、読むのは 1 つずつ。読んでいる間に進んだら、もう 1 度だけ読む */
	private async refresh(round: number): Promise<void> {
		this.isStale = true;
		if (this.isReading) return;
		this.isReading = true;
		while (this.isStale && round === this.round) {
			this.isStale = false;
			const call = await this.read();
			if (call && round === this.round) this.show(call);
		}
		this.isReading = false;
	}

	private async finish(round: number): Promise<void> {
		this.line = null;
		this.patch({ phase: "thinking" });
		for (let i = 0; i < MAX_READS; i += 1) {
			const call = await this.read();
			if (round !== this.round) return;
			if (call) this.show(call);
			if (call && call.endedMs !== null) return this.patch({ phase: "ended" });
			await new Promise((resolve) => setTimeout(resolve, this.deps.waitMs ?? 500));
		}
		// 線が切れたことがサーバーに届いていない。押さえた席を放すため、ここから切る
		const call = await this.deps.api.end(this.callId!).catch(() => null);
		if (round !== this.round) return;
		if (call) this.show(call);
		this.patch(call ? { phase: "ended" } : { ...INITIAL, problem: "end_failed" });
	}

	private read = (): Promise<VoiceCall | null> => this.deps.api.read(this.callId!).catch(() => null);

	private show(call: VoiceCall): void {
		this.patch({ call });
		this.deps.onAdvance(call);
	}

	private fail(round: number, problem: Problem): void {
		if (round === this.round) this.state.set({ ...INITIAL, problem });
	}

	private patch(next: Partial<ConversationState>): void {
		this.state.set((now) => ({ ...now, ...next }));
	}
}

function problemOf(error: unknown): Problem {
	if (!isApiError(error)) return "start_failed";
	if (error.kind === "offline") return "offline";
	if (error.code === "VOICE_LIMIT_REACHED") return "limit_reached";
	return error.code === "NOT_CONFIGURED" ? "model_unavailable" : "start_failed";
}
