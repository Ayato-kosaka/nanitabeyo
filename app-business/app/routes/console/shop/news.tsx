import { ScreenOutline } from "../outline";

export default function NewsScreen() {
	return (
		<ScreenOutline
			title="お知らせ"
			lead="季節の料理や営業の変更を、店ページに短く出します。"
			parts={[{ label: "いま出しているもの", body: "出す期間を決められます" }]}
		/>
	);
}
