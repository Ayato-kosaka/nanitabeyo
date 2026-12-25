import { useQuery } from "@tanstack/react-query";
import type { BookingMemoSupport, MemoCompletion, MemoTranscription } from "@shared/contracts/bookingMemo";
import { SAMPLE_TRANSCRIPT, type CompletionRequest } from "@shared/domain/bookingMemo";
import { useCallback } from "react";
import { apiFetch, storePath } from "../../../lib/api";
import { useStore } from "../../../lib/store";

const NOTHING: BookingMemoSupport = { recording: "off", hasCompletion: false };
const DEMO: BookingMemoSupport = { recording: "sample", hasCompletion: false };

/** 録音の変換と補完。どちらも設定が無ければ使えず、文章の読み取りだけで動作する */
export function useMemoServer(isOpen: boolean) {
	const { store, isDemo } = useStore();
	const { data } = useQuery({
		queryKey: ["booking-memo", store.id],
		queryFn: ({ signal }) => apiFetch<BookingMemoSupport>(storePath(store.id, "/booking-memo"), { signal }),
		enabled: isOpen && !isDemo,
		staleTime: Number.POSITIVE_INFINITY,
		// 分からない間は録音のボタンを出さない。文章の入力は止めない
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
	return { ...(isDemo ? DEMO : (data ?? NOTHING)), transcribe, complete };
}
