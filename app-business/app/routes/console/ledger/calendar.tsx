import { ScreenOutline } from "../outline";

export default function CalendarScreen() {
	return (
		<ScreenOutline
			title="カレンダー"
			lead="1 か月の入りを、組数と人数で見ます。"
			parts={[{ label: "1 日", body: "組数・人数・満席が近い時間帯・休み" }]}
		/>
	);
}
