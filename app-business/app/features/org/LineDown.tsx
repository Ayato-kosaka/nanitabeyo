import { useSyncExternalStore } from "react";
import { useT } from "../../lib/i18n";
import { Notice } from "../../ui";
import { orgMessages } from "./messages";

function subscribe(onChange: () => void) {
	addEventListener("online", onChange);
	addEventListener("offline", onChange);
	return () => {
		removeEventListener("online", onChange);
		removeEventListener("offline", onChange);
	};
}

/** 店の外の画面（会社・自分の設定・店を選ぶ）には台帳の切断中の表示が無い。古い内容を最新と誤解させない */
export function LineDown() {
	const t = useT(orgMessages);
	const isDown = useSyncExternalStore(subscribe, () => !navigator.onLine);
	return isDown ? (
		<div role="status" className="pb-4">
			<Notice tone="warn" title={t("lineDown")}>
				{t("lineDownBody")}
			</Notice>
		</div>
	) : null;
}
