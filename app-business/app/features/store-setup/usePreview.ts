import { useEffect, useRef, useState } from "react";
import { useDebounced } from "../../ui";
import { useStoreSend } from "./api";

/** 保存する前の確認。入力が落ち着いてから問い合わせ、最後に入力した内容の答えだけを返す。`input` が null の間は問い合わせない */
export function usePreview<T>(storeId: string, rest: string, input: object | null) {
	const { send } = useStoreSend(storeId);
	const key = useDebounced(input ? JSON.stringify(input) : null, 500);
	const [preview, setPreview] = useState<T | null>(null);
	const [isFailed, setIsFailed] = useState(false);
	const latest = useRef(0);
	useEffect(() => {
		const turn = ++latest.current;
		if (key === null) return;
		void send<T>("POST", rest, JSON.parse(key), { isReadOnly: true }).then((result) => {
			if (turn !== latest.current) return;
			setIsFailed(!result.ok);
			if (result.ok) setPreview(result.data);
		});
	}, [key, rest, send]);
	return { preview, isFailed };
}
