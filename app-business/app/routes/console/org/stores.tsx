import { ScreenOutline } from "../outline";

export default function OrgStoresScreen() {
	return (
		<ScreenOutline
			title="店の一覧"
			lead="全店の今日の入りと、手を打つことを 1 枚で見ます。"
			parts={[
				{ label: "店", body: "今日の組数・要対応の件数・受付の状態" },
				{ label: "店を足す", body: "いまの店の設定を写して始められます" },
			]}
		/>
	);
}
