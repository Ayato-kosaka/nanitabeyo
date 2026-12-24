import { ScreenOutline } from "../outline";

export default function MessagesScreen() {
	return (
		<ScreenOutline
			title="お客様への文面"
			lead="予約の確認・前日のお知らせ・取消のときに送る文を直します。"
			parts={[
				{ label: "文面", body: "言語ごとに直せます" },
				{ label: "送った記録", body: "届いたか・届かなかったか" },
			]}
		/>
	);
}
