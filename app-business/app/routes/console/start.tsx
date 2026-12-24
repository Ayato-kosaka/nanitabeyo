import { AccountFrame } from "../../shell/AccountFrame";
import { ScreenOutline } from "./outline";

export default function StartScreen() {
	return (
		<AccountFrame>
			<ScreenOutline
				title="お店を登録する"
				lead="会社と店の情報を入れると、すぐに練習用の台帳が使えます。お客様に見せるのは、店の本人確認のあとです。"
				parts={[
					{ label: "1. 会社か個人か", body: "契約する人の名前。あとで変えられます" },
					{ label: "2. 店をさがす", body: "なに食べよに載っている店から選ぶと、住所と営業時間が入ります" },
					{ label: "3. 卓の数", body: "だいたいで構いません。あとで配置図を直せます" },
					{ label: "4. 本人確認", body: "店の電話に自動音声で番号をお伝えします" },
				]}
			/>
		</AccountFrame>
	);
}
