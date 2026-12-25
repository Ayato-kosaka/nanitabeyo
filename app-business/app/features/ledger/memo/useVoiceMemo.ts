import { useEffect, useRef, useState } from "react";
import { isApiError } from "../../../lib/api";
import { startRecording, type Recording, type RecordingFailure } from "./recorder";
import { useLatest } from "./useLatest";

export type VoiceMemoProblem =
	| RecordingFailure
	/** 声が入っていない・雑音で聞き取れない */
	| "unheard"
	/** 録音は残っていて、もう一度送れる */
	| "unsent"
	| "limit"
	| "failed";
export type VoiceMemoState =
	| { phase: "idle" }
	| { phase: "asking" }
	| { phase: "recording"; seconds: number; isQuiet: boolean }
	| { phase: "converting" }
	| { phase: "failed"; problem: VoiceMemoProblem };

/**
 * #2282 録音して文字にするまで。
 *
 * 【設計】録音は、変換が終わるか、画面を閉じるか、担当者が削除した時点で破棄する。
 * 端末にもサーバーにも保存しない。残すのは、送信に失敗して «再送信» を待つ間のメモリの上だけ。
 *
 * ⚠️ 録音の開始から文字になるまでに、メモの入力やお客様の選択が進む。渡された関数は、呼び出す時点の最新のものを使う。
 */
export function useVoiceMemo(handlers: {
	transcribe: (recording: Blob) => Promise<string>;
	onText: (text: string, isCut: boolean) => void;
}) {
	const latest = useLatest(handlers);
	const [state, setState] = useState<VoiceMemoState>({ phase: "idle" });
	const active = useRef<Recording | null>(null);
	const unsent = useRef<{ recording: Blob; isCut: boolean } | null>(null);
	const isOpen = useRef(true);
	useEffect(() => {
		isOpen.current = true;
		return () => {
			isOpen.current = false;
			active.current?.cancel();
			active.current = null;
			unsent.current = null;
		};
	}, []);

	const convert = async (recording: Blob, isCut: boolean) => {
		unsent.current = null;
		setState({ phase: "converting" });
		try {
			const text = recording.size === 0 ? "" : (await latest.current.transcribe(recording)).trim();
			if (!isOpen.current) return;
			setState(text === "" ? { phase: "failed", problem: "unheard" } : { phase: "idle" });
			if (text !== "") latest.current.onText(text, isCut);
		} catch (error) {
			if (!isOpen.current) return;
			const problem = problemOf(error);
			if (problem === "unsent") unsent.current = { recording, isCut };
			setState({ phase: "failed", problem });
		}
	};

	const start = async () => {
		unsent.current = null;
		setState({ phase: "asking" });
		const started = await startRecording({
			onTick: (tick) => setState({ phase: "recording", ...tick }),
			onStop: (recording, isCut) => {
				active.current = null;
				void convert(recording, isCut);
			},
		});
		if (typeof started === "string") return setState({ phase: "failed", problem: started });
		// 許可を待つ間に画面を閉じていたら、マイクを使い続けない
		if (!isOpen.current) return started.cancel();
		active.current = started;
		setState({ phase: "recording", seconds: 0, isQuiet: false });
	};
	return {
		state,
		start: () => void start(),
		stop: () => active.current?.stop(),
		resend: () => {
			const kept = unsent.current;
			if (kept) void convert(kept.recording, kept.isCut);
		},
		/** 送れなかった録音を捨てる・知らせを閉じる */
		discard: () => {
			unsent.current = null;
			setState({ phase: "idle" });
		},
	};
}
export type VoiceMemo = ReturnType<typeof useVoiceMemo>;

function problemOf(error: unknown): VoiceMemoProblem {
	if (!isApiError(error)) return "failed";
	if (error.kind === "rate_limited") return "limit";
	if (error.code === "RECORDING_UNREADABLE") return "unheard";
	return error.isRetryable && error.code !== "NOT_CONFIGURED" ? "unsent" : "failed";
}
