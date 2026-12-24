/**
 * #2194 書き出したファイルを 1 つにまとめる ZIP（圧縮なし）。
 *
 * 【設計】会社のデータの書き出しは CSV が 7 つに分かれる。続けて 7 回ダウンロードさせると、ブラウザーが
 * 2 つ目から止める。圧縮はしない（部品を足さずに済み、書き出しは 1 社に 1 回の操作なので大きさは問題にならない）。
 */
const crcTable = Uint32Array.from({ length: 256 }, (_, index) => {
	let value = index;
	for (let bit = 0; bit < 8; bit += 1) value = value & 1 ? 0xedb88320 ^ (value >>> 1) : value >>> 1;
	return value >>> 0;
});
const crc32 = (bytes: Uint8Array) => {
	let crc = 0xffffffff;
	for (const byte of bytes) crc = crcTable[(crc ^ byte) & 0xff]! ^ (crc >>> 8);
	return (crc ^ 0xffffffff) >>> 0;
};
/** 名前が UTF-8 であることを示すフラグ。無いと、日本語のファイル名が Windows で化ける */
const UTF8_NAME = 0x0800;

const record = (fields: readonly (readonly [size: 2 | 4, value: number])[]) => {
	const view = new DataView(new ArrayBuffer(fields.reduce((sum, [size]) => sum + size, 0)));
	let at = 0;
	for (const [size, value] of fields) {
		if (size === 2) view.setUint16(at, value, true);
		else view.setUint32(at, value, true);
		at += size;
	}
	return new Uint8Array(view.buffer);
};

export function toZip(files: readonly { name: string; text: string }[], at: Date): Uint8Array {
	const encoder = new TextEncoder();
	const time = (at.getHours() << 11) | (at.getMinutes() << 5) | (at.getSeconds() >> 1);
	const date = ((at.getFullYear() - 1980) << 9) | ((at.getMonth() + 1) << 5) | at.getDate();
	const parts: Uint8Array[] = [];
	const directory: Uint8Array[] = [];
	let offset = 0;
	for (const file of files) {
		const name = encoder.encode(file.name);
		const body = encoder.encode(file.text);
		const common = [
			[2, 20],
			[2, UTF8_NAME],
			[2, 0],
			[2, time],
			[2, date],
			[4, crc32(body)],
			[4, body.length],
			[4, body.length],
			[2, name.length],
			[2, 0],
		] as const;
		const header = record([[4, 0x04034b50], ...common]);
		directory.push(record([[4, 0x02014b50], [2, 20], ...common, [2, 0], [2, 0], [2, 0], [4, 0], [4, offset]]), name);
		parts.push(header, name, body);
		offset += header.length + name.length + body.length;
	}
	const size = directory.reduce((sum, part) => sum + part.length, 0);
	const end = record([
		[4, 0x06054b50],
		[2, 0],
		[2, 0],
		[2, files.length],
		[2, files.length],
		[4, size],
		[4, offset],
		[2, 0],
	]);
	const all = [...parts, ...directory, end];
	const out = new Uint8Array(all.reduce((sum, part) => sum + part.length, 0));
	let position = 0;
	for (const part of all) {
		out.set(part, position);
		position += part.length;
	}
	return out;
}
