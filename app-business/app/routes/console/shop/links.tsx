import { ScreenOutline } from "../outline";

export default function LinksScreen() {
	return (
		<ScreenOutline
			title="リンクと QR"
			lead="予約ページの住所を、置き場所ごとに作ります。どこから来た予約かが分かれて出ます。"
			parts={[
				{ label: "予約ページ", body: "そのまま貼れる住所" },
				{ label: "置き場所ごと", body: "SNS のプロフィール・チラシ・卓上の札" },
			]}
		/>
	);
}
