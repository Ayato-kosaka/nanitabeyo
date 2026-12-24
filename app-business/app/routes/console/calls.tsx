import { ScreenOutline } from "./outline";

export default function CallsScreen() {
	return (
		<ScreenOutline
			title="通話"
			lead="電話の AI が受けた通話を、文字と音声で確かめます。"
			parts={[
				{ label: "一覧", body: "いつ・だれから・何の用か・予約になったか" },
				{ label: "折り返しが要る電話", body: "店の人に代わってほしいと言われた通話" },
			]}
		/>
	);
}
