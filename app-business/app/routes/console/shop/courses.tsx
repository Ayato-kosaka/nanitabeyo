import { ScreenOutline } from "../outline";

export default function CoursesScreen() {
	return (
		<ScreenOutline
			title="コース"
			lead="予約と一緒に選べる商品を作ります。"
			parts={[
				{ label: "コース", body: "名前・価格・時間・人数・何日前まで" },
				{ label: "出す場所", body: "予約ページに出すか、店の人だけが使うか" },
			]}
		/>
	);
}
