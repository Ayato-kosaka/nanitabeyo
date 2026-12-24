import { ScreenOutline } from "../outline";

export default function AvailabilityScreen() {
	return (
		<ScreenOutline
			title="空席と受付"
			lead="ネット予約で受け付けている席数と上限を、時間帯ごとに確認します。"
			parts={[
				{ label: "空席", body: "時間帯ごとの残席" },
				{ label: "一時停止", body: "30 分・本日の営業終了まで・再開時刻を指定" },
			]}
		/>
	);
}
