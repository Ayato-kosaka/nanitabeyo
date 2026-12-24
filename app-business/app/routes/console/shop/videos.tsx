import { ScreenOutline } from "../outline";

export default function VideosScreen() {
	return (
		<ScreenOutline
			title="公式の動画"
			lead="店舗の公式 SNS の投稿を、メニューの品目と関連付けます。"
			parts={[
				{ label: "投稿", body: "URL を貼ると取り込みます" },
				{ label: "つなぐ品", body: "動画から、該当する料理のメニューを表示できます" },
			]}
		/>
	);
}
