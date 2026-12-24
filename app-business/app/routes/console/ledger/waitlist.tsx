import { ScreenOutline } from "../outline";

export default function WaitlistScreen() {
	return (
		<ScreenOutline
			title="待ち"
			lead="キャンセル待ちと、店頭で待っているお客様を並べます。"
			parts={[
				{ label: "キャンセル待ち", body: "空いたら知らせる順番" },
				{ label: "店頭の待ち", body: "番号・人数・待ち時間の目安" },
			]}
		/>
	);
}
