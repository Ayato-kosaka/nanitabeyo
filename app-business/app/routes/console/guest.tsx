import { ScreenOutline } from "./outline";

export default function GuestScreen() {
	return (
		<ScreenOutline
			title="お客様の詳細"
			lead="1 人のお客様の来店と好みをまとめて見ます。"
			parts={[
				{ label: "連絡先", body: "電話・メール（見る権限のある人だけ）" },
				{ label: "気をつけること", body: "アレルギー・苦手なもの・申し送り" },
				{ label: "来店の記録", body: "日付・人数・卓・注文・会計" },
			]}
		/>
	);
}
