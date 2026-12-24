import { ScreenOutline } from "../outline";

export default function BillingScreen() {
	return (
		<ScreenOutline
			title="契約と請求"
			lead="現在の契約と、毎月の請求の内訳を確認します。"
			parts={[
				{ label: "今月", body: "従量料金と、その内訳" },
				{ label: "請求書", body: "月ごとの請求書を表示できます" },
			]}
		/>
	);
}
