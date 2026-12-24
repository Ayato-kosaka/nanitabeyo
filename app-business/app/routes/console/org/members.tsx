import { ScreenOutline } from "../outline";

export default function MembersScreen() {
	return (
		<ScreenOutline
			title="メンバー"
			lead="だれが、どの店で、何をできるかを決めます。"
			parts={[
				{ label: "メンバー", body: "名前・店・役割・最後に使った日" },
				{ label: "招待", body: "メールで送ります。7 日で切れます" },
			]}
		/>
	);
}
