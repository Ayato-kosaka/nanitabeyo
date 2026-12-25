import { useQuery } from "@tanstack/react-query";
import type { BookingMemoSupport, MemoCompletion, MemoTranscription } from "@shared/contracts/bookingMemo";
import { SAMPLE_TRANSCRIPT, type CompletionRequest } from "@shared/domain/bookingMemo";
import { useCallback } from "react";
import { apiFetch, storePath } from "../../../lib/api";
import { useStore } from "../../../lib/store";
import { useSyncStatus } from "../../../offline";

/** unknown は、通信できず設定を取得できていない */
export type MemoRecording = BookingMemoSupport["recording"] | "unknown";
type Support = Omit<BookingMemoSupport, "recording"> & { recording: MemoRecording };
const DEMO: Support = { recording: "sample", hasCompletion: false };

/**
 * 録音の変換と補完。どちらも設定が無ければ使えず、文章の読み取りだけで動作する。
 * 設定は、予約の入力欄を開いた時点で取得する。電話を受けてから通信が切断されても、録音の可否を表示できる。
 */
export function useMemoServer() {
	const { store, isDemo } = useStore();
	const { connection } = useSyncStatus();
	const isOnline = connection === "online";
	const { data, isError } = useQuery({
		queryKey: ["booking-memo", store.id],
		queryFn: ({ signal }) => apiFetch<BookingMemoSupport>(storePath(store.id, "/booking-memo"), { signal }),
		enabled: isOnline && !isDemo,
		staleTime: Number.POSITIVE_INFINITY,
		// 取得できなくても、文章の入力は使える
		retry: false,
		throwOnError: false,
	});
	const transcribe = useCallback(
		async (recording: Blob) =>
			isDemo
				? SAMPLE_TRANSCRIPT
				: (
						await apiFetch<MemoTranscription>(storePath(store.id, "/booking-memo/transcriptions"), {
							method: "POST",
							body: recording,
						})
					).text,
		[isDemo, store.id],
	);
	const complete = useCallback(
		(request: CompletionRequest) =>
			apiFetch<MemoCompletion>(storePath(store.id, "/booking-memo/completions"), { method: "POST", body: request }),
		[store.id],
	);
	const support: Support = data ?? { recording: isError || !isOnline ? "unknown" : "off", hasCompletion: false };
	return { ...(isDemo ? DEMO : support), transcribe, complete };
}
