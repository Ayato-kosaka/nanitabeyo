import { ScreenOutline } from "../outline";

export default function MenuScreen() {
	return (
		<ScreenOutline
			title="メニューの編集"
			lead="1 つのメニューの、区分と品を並べます。"
			parts={[
				{ label: "区分", body: "前菜・主菜・飲み物などのまとまり" },
				{ label: "品", body: "並べ替え・価格・売り切れ" },
			]}
		/>
	);
}
