import { ScreenOutline } from "../outline";

export default function ReservationStatsScreen() {
	return (
		<ScreenOutline
			title="予約の分析"
			lead="予約の入り方と、席の使い方を見ます。"
			parts={[
				{ label: "経路", body: "電話・ネット・グルメサイト・飛び込み" },
				{ label: "席", body: "曜日と時間帯ごとの埋まり方・断った数" },
			]}
		/>
	);
}
