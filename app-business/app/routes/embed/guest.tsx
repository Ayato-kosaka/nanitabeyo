import { ScreenOutline } from "../console/outline";

export default function EmbedGuestScreen() {
	return (
		<ScreenOutline
			title="お客様"
			lead="POS の画面の中で、伝票のお客様の来店と好みを見ます。"
			parts={[
				{ label: "気をつけること", body: "アレルギー・苦手なもの・申し送り" },
				{ label: "来店の記録", body: "日付・人数・卓" },
			]}
		/>
	);
}
