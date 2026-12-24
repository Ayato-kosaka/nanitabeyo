import { ScreenOutline } from "../outline";

export default function ReservationNewScreen() {
	return (
		<ScreenOutline
			title="予約を入れる"
			lead="電話を受けながら、日付・人数・時刻・名前の順に入れます。"
			parts={[
				{ label: "いつ・何名", body: "入る時刻だけが出ます。満席なら近い時刻を出します" },
				{ label: "お名前と電話", body: "前に来たお客様なら、番号を打つと出ます" },
				{ label: "ほかに聞くこと", body: "アレルギー・コース・席の希望・メモ" },
			]}
		/>
	);
}
