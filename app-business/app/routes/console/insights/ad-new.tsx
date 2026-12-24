import { ScreenOutline } from "../outline";

export default function AdNewScreen() {
	return (
		<ScreenOutline
			title="募集を作る"
			lead="何を・いつまで・いくらまで、を決めます。"
			parts={[
				{ label: "お願いすること", body: "料理・期間・撮ってほしいもの" },
				{ label: "予算", body: "上限を超えると自動で止まります" },
			]}
		/>
	);
}
