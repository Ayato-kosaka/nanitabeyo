import { ScreenOutline } from "../outline";

export default function MenusScreen() {
	return (
		<ScreenOutline
			title="メニュー"
			lead="品と価格を直します。なに食べよにも同じものが出ます。"
			parts={[
				{ label: "品", body: "名前・価格・写真・アレルギー・説明" },
				{ label: "今日の売り切れ", body: "1 回押すだけで切り替わります" },
			]}
		/>
	);
}
