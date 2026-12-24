import { ScreenOutline } from "../console/outline";

export default function OpsAnnouncementsScreen() {
	return (
		<ScreenOutline
			title="店舗へのお知らせ"
			lead="全店舗または選択した店舗へ、お知らせを配信します。"
			parts={[{ label: "配信する内容", body: "文面・掲載期間・対象店舗" }]}
		/>
	);
}
