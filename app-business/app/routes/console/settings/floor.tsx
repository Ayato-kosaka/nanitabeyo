import { ScreenOutline } from "../outline";

export default function FloorEditScreen() {
	return (
		<ScreenOutline
			title="卓とフロア"
			lead="店の配置図を作ります。"
			parts={[
				{ label: "卓", body: "名前・人数・形・席の種類" },
				{ label: "つなげて使う卓", body: "T7 と T8 で 8 名、のような組み合わせ" },
			]}
		/>
	);
}
