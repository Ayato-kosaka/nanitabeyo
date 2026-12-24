import { ScreenOutline } from "../outline";

export default function VoicesScreen() {
	return (
		<ScreenOutline
			title="声と訂正"
			lead="口コミへの返信と、店舗情報の修正依頼への対応を行います。"
			parts={[
				{ label: "声", body: "なに食べよに投稿された口コミ" },
				{ label: "修正依頼", body: "営業時間・価格などの誤りの報告" },
			]}
		/>
	);
}
