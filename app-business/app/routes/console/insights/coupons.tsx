import { ScreenOutline } from "../outline";

export default function CouponsScreen() {
	return (
		<ScreenOutline
			title="クーポン"
			lead="来店のきっかけを作ります。"
			parts={[
				{ label: "クーポン", body: "内容・使える曜日と時間・枚数" },
				{ label: "使われ方", body: "配った数と、使われた数" },
			]}
		/>
	);
}
