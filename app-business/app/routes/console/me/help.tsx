import { AccountFrame } from "../../../shell/AccountFrame";
import { ScreenOutline } from "../outline";

export default function HelpScreen() {
	return (
		<AccountFrame>
			<ScreenOutline
				title="困ったとき"
				lead="よくある困りごとと、問い合わせ先です。"
				parts={[
					{ label: "すぐ直す", body: "つながらない・印刷できない・入れない" },
					{ label: "問い合わせ", body: "営業時間と、返事までの目安" },
				]}
			/>
		</AccountFrame>
	);
}
