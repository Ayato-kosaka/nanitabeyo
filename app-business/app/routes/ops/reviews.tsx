import { ScreenOutline } from "../console/outline";

export default function OpsReviewsScreen() {
	return (
		<ScreenOutline
			title="訂正と通報"
			lead="情報の間違いの連絡と、通報された投稿を見ます。"
			parts={[{ label: "待っているもの", body: "店・内容・届いた日" }]}
		/>
	);
}
