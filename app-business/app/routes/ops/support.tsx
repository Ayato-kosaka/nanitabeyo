import { ScreenOutline } from "../console/outline";

export default function OpsSupportScreen() {
	return (
		<ScreenOutline
			title="問い合わせ"
			lead="店からの問い合わせに答えます。"
			parts={[{ label: "待っているもの", body: "店・内容・約束した返事の時刻" }]}
		/>
	);
}
