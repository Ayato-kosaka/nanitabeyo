import { useEffect } from "react";

/**
 * ブラウザの札と、読み上げが最初に読む «いまどの画面か»。画面の枠が出すので、画面ごとには書かない。
 * 客の名前や電話を入れない（閲覧の履歴に残る）。
 */
export function PageTitle({ children }: { children: string }) {
	useEffect(() => {
		document.title = children;
	}, [children]);
	return null;
}
