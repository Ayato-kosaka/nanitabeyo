import { ScreenOutline } from "../outline";

export default function WaitlistScreen() {
	return (
		<ScreenOutline
			title="待ち"
			lead="キャンセル待ちと、店頭でお待ちのお客様を一覧で管理します。"
			parts={[
				{ label: "キャンセル待ち", body: "空席が出たときの案内順" },
				{ label: "店頭の順番待ち", body: "番号・人数・待ち時間の目安" },
			]}
		/>
	);
}
