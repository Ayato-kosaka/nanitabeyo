import { ScreenOutline } from "../outline";

export default function BillingScreen() {
	return (
		<ScreenOutline
			title="契約と請求"
			lead="いまの契約と、毎月の請求の内訳を見ます。"
			parts={[
				{ label: "今月", body: "使った分と、その理由" },
				{ label: "請求書", body: "月ごとに開けます" },
			]}
		/>
	);
}
