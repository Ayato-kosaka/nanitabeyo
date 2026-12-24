import { ScreenOutline } from "./outline";

export default function InboxScreen() {
	return (
		<ScreenOutline
			title="受付箱"
			lead="ネット・電話の AI・グルメサイトから入ったものを、店が «見た» にするまで残します。"
			parts={[
				{ label: "新しい予約と変更", body: "押すと «確認済み» になります" },
				{ label: "返事を待っている予約", body: "受ける・断るを選びます" },
				{ label: "確かめること", body: "重なり・同じお客様の二重・送れなかった操作" },
			]}
		/>
	);
}
