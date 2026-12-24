import { ScreenOutline } from "../console/outline";

export default function OpsVerificationsScreen() {
	return (
		<ScreenOutline
			title="店の本人確認"
			lead="書類で確かめる申請を、古い順に見ます。"
			parts={[
				{ label: "申請", body: "店・申請した人・出した書類・待っている時間" },
				{ label: "判断", body: "認める・足りないものを伝える・断る。理由が残ります" },
			]}
		/>
	);
}
