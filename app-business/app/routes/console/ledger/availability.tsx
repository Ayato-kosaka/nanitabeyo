import { ScreenOutline } from "../outline";

export default function AvailabilityScreen() {
	return (
		<ScreenOutline
			title="空席と受付"
			lead="ネットに出している席と、受付の上限を時間帯ごとに見ます。"
			parts={[
				{ label: "空席", body: "時間帯ごとの残り" },
				{ label: "いまだけ止める", body: "30 分・今日の終わりまで・戻す時刻を選ぶ" },
			]}
		/>
	);
}
