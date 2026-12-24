import { ScreenOutline } from "../console/outline";

export default function OpsSupportScreen() {
	return (
		<ScreenOutline
			title="問い合わせ"
			lead="店舗からのお問い合わせに対応します。"
			parts={[{ label: "未対応", body: "店舗・内容・回答予定の日時" }]}
		/>
	);
}
