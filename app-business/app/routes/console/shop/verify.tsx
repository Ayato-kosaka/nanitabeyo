import { ScreenOutline } from "../outline";

export default function VerifyScreen() {
	return (
		<ScreenOutline
			title="店の本人確認"
			lead="この店の人であることを確かめます。確かめると、予約の受付と店ページの編集が使えます。"
			parts={[
				{ label: "電話で確かめる", body: "店の電話に自動音声で番号をお伝えします" },
				{ label: "書類で確かめる", body: "電話が使えないとき。確認に時間がかかります" },
			]}
		/>
	);
}
