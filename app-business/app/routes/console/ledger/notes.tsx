import { ScreenOutline } from "../outline";

export default function NotesScreen() {
	return (
		<ScreenOutline
			title="申し送り"
			lead="次に店に立つ人へ、短く書き残します。"
			parts={[
				{ label: "今日", body: "固定した申し送りが上に出ます" },
				{ label: "過去", body: "日付で戻って読めます" },
			]}
		/>
	);
}
