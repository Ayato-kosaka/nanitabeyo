import { ScreenOutline } from "../outline";

export default function ShopBasicScreen() {
	return (
		<ScreenOutline
			title="基本の情報"
			lead="店名・住所・電話などを直します。直すと、なに食べよの表示も変わります。"
			parts={[
				{ label: "店名・住所・電話", body: "お客様に見えるもの" },
				{ label: "席と設備", body: "個室・禁煙・子ども連れ・支払い方法" },
				{ label: "紹介文", body: "短い 1 文と、くわしい説明" },
			]}
		/>
	);
}
