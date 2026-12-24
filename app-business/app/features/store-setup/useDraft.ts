import { useCallback, useEffect, useState } from "react";

const isSame = (a: unknown, b: unknown) => JSON.stringify(a) === JSON.stringify(b);

/**
 * 読んだ値を元に、画面の中だけで直す控え。直した所があるかは中身で比べる
 * （触ってから元に戻したときに «保存していない変更» を残さない）。
 *
 * 値に入っている `revision` ごと持つ。直している途中にほかの人の保存が届いても、打ちかけは消さず、
 * 古い revision のまま送って «先に直していました» と断らせる（黙って上書きしない）。
 */
export function useDraft<T extends object>(saved: T) {
	const [state, setState] = useState({ base: saved, draft: saved });
	const isDirty = !isSame(state.draft, state.base);
	useEffect(() => {
		setState((current) =>
			isSame(current.base, saved) || !isSame(current.draft, current.base) ? current : { base: saved, draft: saved },
		);
	}, [saved]);
	const setDraft = useCallback(
		(next: T | ((current: T) => T)) =>
			setState((current) => ({ ...current, draft: typeof next === "function" ? next(current.draft) : next })),
		[],
	);
	const set = useCallback((patch: Partial<T>) => setDraft((current) => ({ ...current, ...patch })), [setDraft]);
	/** 保存が通った・«新しい内容にする» を選んだ */
	const accept = useCallback((value: T) => setState({ base: value, draft: value }), []);
	return { draft: state.draft, base: state.base, set, setDraft, accept, isDirty };
}
