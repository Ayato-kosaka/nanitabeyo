import { ScreenOutline } from "../outline";

export default function LedgerListScreen() {
	return (
		<ScreenOutline
			title="リスト"
			lead="その日の予約を、時刻の順に見ます。"
			parts={[
				{ label: "1 行", body: "時刻・名前・人数・卓・経路・状態・次に押すもの" },
				{ label: "取り消した予約", body: "ここにだけ出ます" },
			]}
		/>
	);
}
