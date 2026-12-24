import { ScreenOutline } from "../outline";

export default function NotificationSettingsScreen() {
	return (
		<ScreenOutline
			title="店への知らせ"
			lead="どの出来事を、だれに、どこへ知らせるかを決めます。"
			parts={[
				{ label: "知らせる出来事", body: "当日の新しい予約・直前の取消・返事待ち" },
				{ label: "届け先", body: "この端末・メール・スマホ" },
			]}
		/>
	);
}
