/**
 * 保存できないときに、修正が必要な先頭の欄へ移動する。何も起きていないように見せないため。
 *
 * 入力欄は `aria-invalid`、複数の部品をまとめた欄（写真・期間など）は `tabIndex={-1}` と `data-invalid` で示す。
 */
export const focusFirstInvalid = (scope: string) =>
	focusFirst(`${scope} [aria-invalid='true'], ${scope} [data-invalid='true']`);
/** 条件に一致する先頭の欄へ移動し、その欄の説明（aria-describedby）が見える位置にする */
export function focusFirst(selector: string) {
	// エラーの表示が画面に反映されてから探す
	requestAnimationFrame(() => {
		const first = document.querySelector<HTMLElement>(selector);
		if (!first) return;
		openDetailsOf(first);
		first.focus();
		// 写真の欄のように画面より高い欄では、欄の中央に合わせると理由が画面の外に残る
		const [reasonId = ""] = (first.getAttribute("aria-describedby") ?? "").split(" ");
		const reason = document.getElementById(reasonId);
		(reason ?? first).scrollIntoView?.({ block: "center" });
	});
}

/** 折りたたみの中にある欄は、開かないと移動できない */
function openDetailsOf(field: HTMLElement) {
	for (let details = field.closest("details"); details; details = details.parentElement?.closest("details") ?? null)
		details.open = true;
}
/** 指定した id の要素の中にある欄へ移動する。折りたたみの中にある場合は開く */
export function focusFieldIn(id: string) {
	const field = document.getElementById(id)?.querySelector<HTMLElement>("input, textarea, select, button");
	if (!field) return;
	openDetailsOf(field);
	field.focus();
	field.scrollIntoView?.({ block: "center" });
}
