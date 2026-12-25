/**
 * 選択されたファイルから、登録できる枚数までの写真を受け取る。受け取らなかった数は、必ず画面に表示する。
 *
 * 種類が分からないファイルも受け取る（端末によっては、HEIC の写真の種類が空になる）。開けるかどうかは
 * 送信の結果で判定し、開けなければ理由をその写真に表示する。
 */
export function pickImages(files: Iterable<File>, room: number): { images: File[]; dropped: number } {
	const all = [...files];
	const images = all.filter(({ type }) => type === "" || type.startsWith("image/")).slice(0, Math.max(0, room));
	return { images, dropped: all.length - images.length };
}
