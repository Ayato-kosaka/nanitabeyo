import { ScreenOutline } from "../outline";

export default function PaymentPolicyScreen() {
	return (
		<ScreenOutline
			title="決済の規則"
			lead="カードを預かる条件と、キャンセル料を決めます。"
			parts={[
				{ label: "いつカードを求めるか", body: "人数・コース・曜日" },
				{ label: "キャンセル料", body: "いつから・いくら" },
			]}
		/>
	);
}
