import { ScreenOutline } from "../outline";

export default function FloorScreen() {
	return (
		<ScreenOutline
			title="フロア"
			lead="店の配置図の上で、どの卓に誰がいるかを見ます。"
			parts={[
				{ label: "卓", body: "名前と人数・あと何分" },
				{ label: "次の予約", body: "この卓に次に来る組と時刻" },
			]}
		/>
	);
}
