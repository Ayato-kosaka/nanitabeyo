import { AccountFrame } from "../../../shell/AccountFrame";
import { ScreenOutline } from "../outline";

export default function MyNotificationsScreen() {
	return (
		<AccountFrame>
			<ScreenOutline
				title="知らせ"
				lead="ご自身宛ての通知です。"
				parts={[{ label: "新着", body: "予約・契約・運営からのお知らせ" }]}
			/>
		</AccountFrame>
	);
}
