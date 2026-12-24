import { ScreenOutline } from "../outline";

export default function MenuImportScreen() {
	return (
		<ScreenOutline
			title="写真から読み取る"
			lead="メニュー表の写真から、品と価格を読み取ります。確かめてから入ります。"
			parts={[
				{ label: "写真", body: "何枚でも選べます" },
				{ label: "確かめる", body: "読み取った品と価格を直して保存します" },
			]}
		/>
	);
}
