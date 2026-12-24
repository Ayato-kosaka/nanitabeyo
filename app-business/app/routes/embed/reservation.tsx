import { ScreenOutline } from "../console/outline";

export default function EmbedReservationScreen() {
	return (
		<ScreenOutline
			title="予約の詳細"
			lead="POS の画面の中で、1 件の予約を見て直します。"
			parts={[{ label: "内容", body: "日時・人数・卓・アレルギー・申し送り" }]}
		/>
	);
}
