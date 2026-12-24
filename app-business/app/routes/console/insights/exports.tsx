import { ScreenOutline } from "../outline";

export default function ExportsScreen() {
	return (
		<ScreenOutline
			title="書き出しの履歴"
			lead="だれが・いつ・何を持ち出したかが残ります。"
			parts={[{ label: "書き出し", body: "顧客・予約・分析。理由を書いてから出します" }]}
		/>
	);
}
