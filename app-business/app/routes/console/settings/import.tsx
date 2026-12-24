import { ScreenOutline } from "../outline";

export default function ImportScreen() {
	return (
		<ScreenOutline
			title="取り込み"
			lead="いまお使いの台帳から書き出したファイルを読み込みます。"
			parts={[
				{ label: "ファイル", body: "顧客・予約。列の意味を確かめてから入れます" },
				{ label: "やり直し", body: "取り込んだ分だけを、まとめて戻せます" },
			]}
		/>
	);
}
