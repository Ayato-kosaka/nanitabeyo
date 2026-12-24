import { ScreenOutline } from "../outline";

export default function AdsScreen() {
	return (
		<ScreenOutline
			title="投稿の募集"
			lead="店を紹介してくれる人を募り、来店につながった分だけ払います。"
			parts={[
				{ label: "いまの募集", body: "使った予算と、つながった予約" },
				{ label: "お知らせの表示", body: "«PR» の表示は必ず付きます" },
			]}
		/>
	);
}
