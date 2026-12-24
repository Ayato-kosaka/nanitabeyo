import { AccountFrame } from "../../../shell/AccountFrame";
import { ScreenOutline } from "../outline";

export default function MyNotificationsScreen() {
	return (
		<AccountFrame>
			<ScreenOutline
				title="知らせ"
				lead="あなたに届いた知らせです。"
				parts={[{ label: "新しいもの", body: "予約・契約・お知らせ" }]}
			/>
		</AccountFrame>
	);
}
