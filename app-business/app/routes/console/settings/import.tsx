import { ScreenOutline } from "../outline";

export default function ImportScreen() {
	return (
		<ScreenOutline
			title="取り込み"
			lead="現在ご利用の予約台帳から書き出したファイルを取り込みます。"
			parts={[
				{ label: "ファイル", body: "顧客・予約のファイルを、列の対応を確認してから取り込みます" },
				{ label: "やり直し", body: "取り込んだデータのみを、一括で取り消せます" },
			]}
		/>
	);
}
