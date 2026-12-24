/**
 * ブラウザの保存の操作へ渡す。
 * #2194 【設計】URL をすぐに破棄すると、Safari では保存が始まる前に内容を読めなくなる。時間を置いて破棄する。
 */
export function saveFile(content: BlobPart, type: string, fileName: string) {
	const url = URL.createObjectURL(new Blob([content], { type }));
	Object.assign(document.createElement("a"), { href: url, download: fileName }).click();
	setTimeout(() => URL.revokeObjectURL(url), 60_000);
}
