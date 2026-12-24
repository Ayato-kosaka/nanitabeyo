import { ScreenOutline } from "../outline";

export default function SecurityScreen() {
	return (
		<ScreenOutline
			title="安全"
			lead="ログインの守りを固めます。"
			parts={[
				{ label: "二段階の確認", body: "全員に求めるかを決めます" },
				{ label: "会社のログイン", body: "会社のアカウントで入れるようにします" },
			]}
		/>
	);
}
