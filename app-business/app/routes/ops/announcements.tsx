import { ScreenOutline } from "../console/outline";

export default function OpsAnnouncementsScreen() {
	return (
		<ScreenOutline
			title="店へのお知らせ"
			lead="全店か、選んだ店に知らせを出します。"
			parts={[{ label: "出すもの", body: "文面・出す期間・対象の店" }]}
		/>
	);
}
