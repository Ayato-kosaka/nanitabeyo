import { ScreenOutline } from "../outline";

export default function NotesScreen() {
	return (
		<ScreenOutline
			title="申し送り"
			lead="次の担当者への連絡事項を記録します。"
			parts={[
				{ label: "今日", body: "固定した申し送りは先頭に表示されます" },
				{ label: "過去", body: "過去の日付の申し送りを確認できます" },
			]}
		/>
	);
}
