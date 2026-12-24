import { ScreenOutline } from "../outline";

export default function AdNewScreen() {
	return (
		<ScreenOutline
			title="投稿の募集を作成する"
			lead="依頼内容・募集期間・予算の上限を設定します。"
			parts={[
				{ label: "依頼内容", body: "料理・募集期間・撮影内容" },
				{ label: "予算", body: "上限額に達すると、募集を自動で停止します" },
			]}
		/>
	);
}
