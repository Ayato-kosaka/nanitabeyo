import { ScreenOutline } from "../outline";

export default function LeaveScreen() {
	return (
		<ScreenOutline
			title="休む・やめる"
			lead="店を休ませる・閉じる・契約をやめる前に、残っている予約とデータを確かめます。"
			parts={[
				{ label: "残っている予約", body: "お客様への連絡が要るもの" },
				{ label: "データ", body: "書き出せる期間" },
			]}
		/>
	);
}
