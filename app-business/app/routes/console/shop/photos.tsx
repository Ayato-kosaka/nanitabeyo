import { ScreenOutline } from "../outline";

export default function PhotosScreen() {
	return (
		<ScreenOutline
			title="写真"
			lead="料理・店内・外観の写真を並べます。"
			parts={[
				{ label: "並び", body: "1 枚目が一覧に出ます" },
				{ label: "分け方", body: "料理・店内・外観・メニュー表" },
			]}
		/>
	);
}
