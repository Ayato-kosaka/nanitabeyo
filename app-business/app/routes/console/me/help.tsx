import { AccountFrame } from "../../../shell/AccountFrame";
import { ScreenOutline } from "../outline";

export default function HelpScreen() {
	return (
		<AccountFrame>
			<ScreenOutline
				title="ヘルプ"
				lead="よくある質問と、お問い合わせ窓口です。"
				parts={[
					{ label: "すぐに解決する", body: "接続できない・印刷できない・ログインできない" },
					{ label: "問い合わせ", body: "受付時間と、回答までの目安" },
				]}
			/>
		</AccountFrame>
	);
}
