import { ScreenOutline } from "../console/outline";

export default function EmbedReservationNewScreen() {
	return (
		<ScreenOutline
			title="予約を登録する"
			lead="POS の画面の中で、卓と時刻が決まった状態から始めます。"
			parts={[
				{ label: "お名前と電話", body: "POS から渡された番号があれば入っています" },
				{ label: "いつ・何名・卓", body: "POS で押した卓と時刻が入っています" },
			]}
		/>
	);
}
