import { ScreenOutline } from "../outline";

export default function VoicesScreen() {
	return (
		<ScreenOutline
			title="声と訂正"
			lead="お客様の声に返信し、情報の間違いの連絡に答えます。"
			parts={[
				{ label: "声", body: "なに食べよに付いた感想" },
				{ label: "訂正の連絡", body: "営業時間や価格が違うという知らせ" },
			]}
		/>
	);
}
