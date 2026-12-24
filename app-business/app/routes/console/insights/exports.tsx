import { ScreenOutline } from "../outline";

export default function ExportsScreen() {
	return (
		<ScreenOutline
			title="書き出しの履歴"
			lead="ダウンロードした担当者・日時・内容を記録します。"
			parts={[{ label: "書き出し", body: "顧客・予約・分析のデータを、理由を入力して書き出します" }]}
		/>
	);
}
