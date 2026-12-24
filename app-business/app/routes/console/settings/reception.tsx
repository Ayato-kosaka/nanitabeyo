import { ScreenOutline } from "../outline";

export default function ReceptionScreen() {
	return (
		<ScreenOutline
			title="受付の規則"
			lead="ネット予約を、いつ・何名まで・どのくらい前まで受けるかを決めます。"
			parts={[
				{ label: "時間帯", body: "昼・夜ごとの受付と、最後の入店" },
				{ label: "席の時間", body: "人数ごとの滞在の長さと、片付けの時間" },
				{ label: "上限", body: "同じ時刻に受ける組数と人数" },
				{ label: "締切", body: "何分前まで受けるか・何日先まで受けるか" },
			]}
		/>
	);
}
