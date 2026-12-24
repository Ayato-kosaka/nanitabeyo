import { ScreenOutline } from "../console/outline";

export default function EmbedLedgerScreen() {
	return (
		<ScreenOutline
			title="台帳"
			lead="POS の画面の中で、今日の台帳を見ます。卓を押すと、その予約が開きます。"
			parts={[
				{ label: "タイムライン", body: "app/features/ledger の Timeline をそのまま置きます" },
				{ label: "書き込み", body: "POS から渡された役割の範囲だけ" },
			]}
		/>
	);
}
