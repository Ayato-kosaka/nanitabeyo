import { ScreenOutline } from "../outline";

export default function AdsScreen() {
	return (
		<ScreenOutline
			title="投稿の募集"
			lead="店舗を紹介する投稿者を募集し、来店につながった成果に応じて報酬を支払います。"
			parts={[
				{ label: "募集中", body: "使用した予算と、投稿経由の予約" },
				{ label: "広告表記", body: "投稿には「PR」の表記が必ず付きます" },
			]}
		/>
	);
}
