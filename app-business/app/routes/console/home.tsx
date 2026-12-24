import { ScreenOutline } from "./outline";

export default function HomeScreen() {
	return (
		<ScreenOutline
			title="ホーム"
			lead="開店前に 1 枚で、今日の入りと、先に手を打つことを確かめます。"
			parts={[
				{ label: "今日の入り", body: "組数・人数・時間帯ごとの波" },
				{ label: "先に見ること", body: "新しい予約・変更・取消・卓が決まっていない予約" },
				{ label: "気をつけるお客様", body: "アレルギー・記念日・常連・前回の申し送り" },
				{ label: "申し送り", body: "昨日の店長から今日の店へ" },
			]}
		/>
	);
}
