import { ScreenOutline } from "../outline";

export default function VideosScreen() {
	return (
		<ScreenOutline
			title="公式の動画"
			lead="店の SNS の投稿を、メニューの品につなぎます。"
			parts={[
				{ label: "投稿", body: "URL を貼ると取り込みます" },
				{ label: "つなぐ品", body: "動画から、その料理のメニューが開きます" },
			]}
		/>
	);
}
