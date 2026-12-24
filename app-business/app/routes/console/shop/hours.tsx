import { ScreenOutline } from "../outline";

export default function HoursScreen() {
	return (
		<ScreenOutline
			title="営業時間"
			lead="曜日ごとの営業時間です。1 回直すと、店ページと予約の受付の両方に効きます。"
			parts={[
				{ label: "曜日ごと", body: "昼と夜を分けて入れられます" },
				{ label: "最後の入店", body: "予約を受ける最後の時刻" },
			]}
		/>
	);
}
