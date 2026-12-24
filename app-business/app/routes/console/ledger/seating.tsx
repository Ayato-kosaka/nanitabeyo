import { ScreenOutline } from "../outline";

export default function SeatingScreen() {
	return (
		<ScreenOutline
			title="締めと未配置"
			lead="その日の卓を固めます。前に確かめたときから変わった予約だけが出ます。"
			parts={[
				{ label: "卓が決まっていない予約", body: "空いている卓と、入れるために動かす案" },
				{ label: "変わった予約", body: "追加・移動・取消を時刻の順に" },
				{ label: "締める", body: "締めたあとは、自動では動きません" },
			]}
		/>
	);
}
