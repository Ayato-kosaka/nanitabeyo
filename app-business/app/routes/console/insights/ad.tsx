import { ScreenOutline } from "../outline";

export default function AdScreen() {
	return (
		<ScreenOutline
			title="募集の詳細"
			lead="応募された投稿と、投稿経由の予約を確認します。"
			parts={[
				{ label: "投稿", body: "内容を確認して検収します" },
				{ label: "結果", body: "表示回数・店舗ページの閲覧数・予約数" },
			]}
		/>
	);
}
