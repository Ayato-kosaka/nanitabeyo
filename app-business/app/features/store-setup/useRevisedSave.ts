import { useState } from "react";
import { useT } from "../../lib/i18n";
import { showToast } from "../../ui";
import { useStoreSend, type Sent } from "./api";
import { commonMessages } from "./messages";
import type { useDraft } from "./useDraft";

type Draft<T extends object> = ReturnType<typeof useDraft<T>>;

/** revision つきの «まとめて保存»。ぶつかったら isConflict が立ち、どちらを残すかを ConflictNotice で選ばせる */
export function useRevisedSave<T extends { revision: string }, Answer = T>(
	storeId: string,
	rest: string,
	{ draft, accept }: Pick<Draft<T>, "draft" | "accept">,
	latest: T,
	toInput: (value: T) => object,
	/** API が «画面 1 枚ぶん» を返すとき、控えにする所だけを抜き出す */
	toSaved: (answer: Answer) => T = (answer) => answer as unknown as T,
) {
	const t = useT(commonMessages);
	const { send, isBusy } = useStoreSend(storeId);
	const [error, setError] = useState<Extract<Sent<Answer>, { ok: false }> | null>(null);
	const save = async (value: T = draft): Promise<boolean> => {
		setError(null);
		const result = await send<Answer>("PUT", rest, toInput(value));
		if (!result.ok) {
			setError(result);
			return false;
		}
		accept(toSaved(result.data));
		showToast({ message: t("saved") });
		return true;
	};
	const isConflict = error?.code === "EDITED_BY_OTHERS";
	return {
		save,
		isBusy,
		isConflict,
		errorText: isConflict ? null : (error?.error ?? null),
		error,
		takeTheirs: () => {
			setError(null);
			accept(latest);
		},
		keepMine: () => void save({ ...draft, revision: latest.revision }),
		clearError: () => setError(null),
	};
}
