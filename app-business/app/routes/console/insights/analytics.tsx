import { ScreenOutline } from "../outline";

export default function AnalyticsScreen() {
	return (
		<ScreenOutline
			title="今週の 1 枚"
			lead="先週と比べて何が変わったかを、1 枚で見ます。"
			parts={[
				{ label: "入り", body: "組数・人数・席の埋まり方" },
				{ label: "気になること", body: "無断・取消・断った予約が増えた時間帯" },
			]}
		/>
	);
}
