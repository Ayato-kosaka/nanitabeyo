/**
 * 保存できないときに、修正が必要な先頭の欄へ移動する。何も起きていないように見せないため。
 *
 * 入力欄は `aria-invalid`、複数の部品をまとめた欄（写真・期間など）は `tabIndex={-1}` と `data-invalid` で示す。
 */
export function focusFirstInvalid(scope: string) {
	// エラーの表示が画面に反映されてから探す
	requestAnimationFrame(() => {
		const first = document.querySelector<HTMLElement>(`${scope} [aria-invalid='true'], ${scope} [data-invalid='true']`);
		if (!first) return;
		// 折りたたみの中にある欄は、開かないと移動できない
		for (let details = first.closest("details"); details; details = details.parentElement?.closest("details") ?? null)
			details.open = true;
		first.focus();
		// 写真の欄のように画面より高い欄では、欄の中央に合わせると理由が画面の外に残る
		const reason = document.getElementById(first.getAttribute("aria-describedby") ?? "");
		(reason ?? first).scrollIntoView?.({ block: "center" });
	});
}
