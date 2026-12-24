import { ScreenOutline } from "../outline";

export default function LeaveScreen() {
	return (
		<ScreenOutline
			title="休止・解約"
			lead="店舗の休止・閉店・解約の前に、今後の予約と保存データを確認します。"
			parts={[
				{ label: "今後の予約", body: "お客様への連絡が必要な予約" },
				{ label: "データ", body: "データの書き出しが可能な期間" },
			]}
		/>
	);
}
