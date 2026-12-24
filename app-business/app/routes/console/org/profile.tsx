import { ScreenOutline } from "../outline";

export default function OrgProfileScreen() {
	return (
		<ScreenOutline
			title="会社の情報"
			lead="契約と請求書に載る内容です。"
			parts={[
				{ label: "会社", body: "名前・住所・登録番号" },
				{ label: "規約", body: "同意した日と版" },
			]}
		/>
	);
}
