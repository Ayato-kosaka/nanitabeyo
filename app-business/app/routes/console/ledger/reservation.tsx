import { ScreenOutline } from "../outline";

export default function ReservationScreen() {
	return (
		<ScreenOutline
			title="予約の詳細"
			lead="1 件の予約の内容と、これまでの変更を見ます。"
			parts={[
				{ label: "いまの状態", body: "来店・会計・退店・取消を押します" },
				{ label: "内容", body: "日時・人数・卓・コース・アレルギー・メモ" },
				{ label: "変更の記録", body: "だれが・いつ・何を直したか" },
			]}
		/>
	);
}
