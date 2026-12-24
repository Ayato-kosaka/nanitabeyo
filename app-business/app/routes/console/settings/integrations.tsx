import { ScreenOutline } from "../outline";

export default function IntegrationsScreen() {
	return (
		<ScreenOutline
			title="連携"
			lead="グルメサイト・POS・予約ボタンとつなぎます。"
			parts={[
				{ label: "つないでいるもの", body: "最後に届いた時刻と、止まっていないか" },
				{ label: "つなげるもの", body: "グルメサイト・POS・地図の予約ボタン" },
			]}
		/>
	);
}
