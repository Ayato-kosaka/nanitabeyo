import type { StepUpRequest } from "../api";
import { createExternalStore, useExternalStore } from "../externalStore";

/**
 * #2197 共用端末で、店長が «この 1 回だけ» 許す。
 *
 * 【設計】操作者は店長に替わらない（店長が離れたあと、スタッフが店長のまま操作を続けないため）。
 * 許しは、これから送る要求の中身に付くので、画面は «店長が要るか» を知らなくてよい。
 */
export type { StepUpRequest };
/** what は «何を許すか»。店長は途中から来るので、窓だけを見て決められるように */
type Question = StepUpRequest & { what?: string };
type Asking = Question & { finish: (token: string | null) => void };
const asking = createExternalStore<Asking | null>(null);
/** 窓（shell/ManagerGate）が読む */
export const useStepUpRequest = () => useExternalStore(asking);

let hasGate = false;
/** 窓が画面にあることを知らせる。無い画面では待たずに断る（待つと永遠に返らない） */
export function mountStepUpGate(): () => void {
	hasGate = true;
	return () => {
		hasGate = false;
		asking.get()?.finish(null);
	};
}

/** 店長の番号を聞く。通ったら `x-step-up` に付ける鍵、やめたら null */
export function requestStepUp(request: Question): Promise<string | null> {
	// 別の操作の許しを待っている間は断る。1 つの番号で 2 つの操作が通ると、店長は何を許したのか分からない
	if (!hasGate || asking.get()) return Promise.resolve(null);
	return new Promise<string | null>((resolve) => {
		asking.set({ ...request, finish: resolve });
	}).finally(() => asking.set(null));
}
