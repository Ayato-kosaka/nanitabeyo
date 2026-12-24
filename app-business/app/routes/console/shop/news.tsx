import { ScreenOutline } from "../outline";

export default function NewsScreen() {
	return (
		<ScreenOutline
			title="お知らせ"
			lead="季節の料理や営業時間の変更を、店舗ページに掲載します。"
			parts={[{ label: "掲載中", body: "掲載期間を設定できます" }]}
		/>
	);
}
