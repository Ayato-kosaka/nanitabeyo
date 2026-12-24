import { ScreenOutline } from "../outline";

export default function NotificationSettingsScreen() {
	return (
		<ScreenOutline
			title="店舗への通知"
			lead="通知する内容・通知先の担当者・送信方法を設定します。"
			parts={[
				{ label: "通知の対象", body: "当日の新規予約・直前のキャンセル・承認待ち" },
				{ label: "届け先", body: "この端末・メール・スマートフォン" },
			]}
		/>
	);
}
