import { ScreenOutline } from "../outline";

export default function RolesScreen() {
	return (
		<ScreenOutline
			title="役割"
			lead="店長・スタッフ・閲覧だけの人が、できることを変えます。"
			parts={[{ label: "できること", body: "役割ごとに付け外しします。お金と会社の操作は渡せません" }]}
		/>
	);
}
