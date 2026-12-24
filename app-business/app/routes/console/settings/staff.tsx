import { ScreenOutline } from "../outline";

export default function StaffScreen() {
	return (
		<ScreenOutline
			title="スタッフと端末"
			lead="店に置く共用の端末で «だれが押したか» を残します。"
			parts={[
				{ label: "スタッフ", body: "名前・役割・番号（PIN）" },
				{ label: "端末", body: "この端末を足す・外す・最後に使った時刻" },
			]}
		/>
	);
}
