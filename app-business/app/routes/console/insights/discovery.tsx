import { ScreenOutline } from "../outline";

export default function DiscoveryScreen() {
	return (
		<ScreenOutline
			title="なに食べよでの動き"
			lead="お客様が店をどう見つけ、どこまで進んだかを見ます。"
			parts={[
				{ label: "見つけた人", body: "料理を見た・店ページを開いた・地図を開いた" },
				{ label: "よく見られた料理", body: "予約につながった投稿" },
			]}
		/>
	);
}
