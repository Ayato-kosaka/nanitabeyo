import { ScreenOutline } from "../outline";

export default function ShopPageScreen() {
	return (
		<ScreenOutline
			title="店ページ"
			lead="いまお客様に見えている内容と、足りないものを確かめます。"
			parts={[
				{ label: "お客様の見え方", body: "なに食べよでの表示をそのまま" },
				{ label: "足すと効くもの", body: "営業時間・写真・メニューのうち、まだ無いもの" },
			]}
		/>
	);
}
