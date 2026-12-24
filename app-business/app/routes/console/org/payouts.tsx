import { ScreenOutline } from "../outline";

export default function PayoutsScreen() {
	return (
		<ScreenOutline
			title="受取口座と入金"
			lead="お客様から預かったお金が、いつ・いくら入るかを見ます。"
			parts={[
				{ label: "次の入金", body: "日付と金額" },
				{ label: "受取口座", body: "変えるときは、もう一度本人確認をします" },
			]}
		/>
	);
}
