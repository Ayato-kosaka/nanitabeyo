import { ScreenOutline } from "../outline";

export default function MenuImportScreen() {
	return (
		<ScreenOutline
			title="写真からメニューを登録する"
			lead="メニュー表の写真から、品目と価格を読み取ります。内容を確認してから登録します。"
			parts={[
				{ label: "写真", body: "複数枚を選択できます" },
				{ label: "確かめる", body: "読み取った品目と価格を確認・修正して保存します" },
			]}
		/>
	);
}
