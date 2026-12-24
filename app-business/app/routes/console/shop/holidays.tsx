import { ScreenOutline } from "../outline";

export default function HolidaysScreen() {
	return (
		<ScreenOutline
			title="休みと特別な日"
			lead="臨時休業・貸切・時短・年末年始を入れます。"
			parts={[
				{ label: "カレンダー", body: "日を選んで、休み・時短・貸切を付けます" },
				{ label: "入っている予約", body: "その日に予約があれば、先に知らせます" },
			]}
		/>
	);
}
