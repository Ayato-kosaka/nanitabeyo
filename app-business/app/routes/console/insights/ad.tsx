import { ScreenOutline } from "../outline";

export default function AdScreen() {
	return (
		<ScreenOutline
			title="募集の詳細"
			lead="集まった投稿と、つながった予約を見ます。"
			parts={[
				{ label: "投稿", body: "内容を確かめて受け取ります" },
				{ label: "結果", body: "見られた数・店ページ・予約" },
			]}
		/>
	);
}
