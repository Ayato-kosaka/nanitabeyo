import { useCallback, useState } from "react";
import { apiFetch, storePath, type ApiRequest } from "../../lib/api";
import { useT } from "../../lib/i18n";
import { useStore } from "../../lib/store";
import { showToast } from "../../ui";
import { failureText, isCancelled } from "./failure";
import { failureMessages } from "./messages";

export type Written<T> = { ok: true; data: T } | { ok: false; error: unknown };

/** メニュー・コース・写真の書き込み。断られたら理由を知らせに出す（呼んだ側は «通らなかった後» だけ書けばよい） */
export function useWrite() {
	const { store, requireOperator } = useStore();
	const t = useT(failureMessages);
	const [isBusy, setIsBusy] = useState(false);
	const write = useCallback(
		async <T = void>(
			method: NonNullable<ApiRequest["method"]>,
			path: string,
			body?: unknown,
			/** 理由を画面の中で見せるとき、知らせを出さない code */
			quietCodes: readonly string[] = [],
		): Promise<Written<T>> => {
			if (!(await requireOperator())) return { ok: false, error: null };
			setIsBusy(true);
			try {
				return { ok: true, data: await apiFetch<T>(storePath(store.id, path), { method, body }) };
			} catch (error) {
				const code = (error as { code?: string }).code ?? "";
				if (!isCancelled(error) && !quietCodes.includes(code))
					showToast({ message: failureText(error, t), tone: "failed" });
				return { ok: false, error };
			} finally {
				setIsBusy(false);
			}
		},
		[requireOperator, store.id, t],
	);
	return { write, isBusy };
}
