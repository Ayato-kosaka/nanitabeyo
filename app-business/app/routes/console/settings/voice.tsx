import { ScreenOutline } from "../outline";

export default function VoiceSettingsScreen() {
	return (
		<ScreenOutline
			title="電話の AI"
			lead="電話に出られないときに、代わりに受ける AI の話し方と範囲を決めます。"
			parts={[
				{ label: "受ける時間", body: "営業中に出られないとき・営業時間外" },
				{ label: "答えること", body: "営業時間・席・予約。ほかは店の人につなぎます" },
			]}
		/>
	);
}
