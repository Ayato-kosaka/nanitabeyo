import { ScreenOutline } from "../outline";

export default function DayReportScreen() {
	return (
		<ScreenOutline
			title="日報"
			lead="1 日の結果を確かめて、締めます。"
			parts={[
				{ label: "結果", body: "組数・人数・無断・取消・売上" },
				{ label: "気づき", body: "明日の店への一言" },
			]}
		/>
	);
}
