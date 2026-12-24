import { ScreenOutline } from "./outline";

export default function GuestsScreen() {
	return (
		<ScreenOutline
			title="顧客"
			lead="名前か電話番号の下 4 桁で探します。"
			parts={[
				{ label: "一覧", body: "名前・来店の回数・最後に来た日" },
				{ label: "絞り込み", body: "アレルギー・常連・しばらく来ていないお客様" },
			]}
		/>
	);
}
