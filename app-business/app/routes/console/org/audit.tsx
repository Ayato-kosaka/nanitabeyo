import { ScreenOutline } from "../outline";

export default function AuditScreen() {
	return (
		<ScreenOutline
			title="操作の履歴"
			lead="だれが・いつ・何をしたかが残ります。消せません。"
			parts={[{ label: "一覧", body: "人・店・操作で絞り込めます" }]}
		/>
	);
}
