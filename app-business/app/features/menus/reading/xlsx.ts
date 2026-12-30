/**
 * #2246 表計算のファイル（.xlsx）を、タブ区切りの文章にする。読んだ後は CSV と同じ規則で料理にする。
 *
 * 【設計】
 * - .xlsx は zip と XML でできており、ブラウザの標準の機能（DecompressionStream・DOMParser）だけで読める。
 *   必要なのはセルの表示どおりの値だけで、書式・計算・画像は扱わないため、依存を追加しない。
 * - 展開後の大きさに上限を設ける。小さなファイルが巨大なデータに展開され、端末が停止することを防ぐ。
 */

/** old: 旧形式（.xls）またはパスワード付き / broken: 壊れている、または表計算のファイルではない */
export class WorkbookError extends Error {
	constructor(readonly reason: "old" | "broken" | "too_large") {
		super(reason);
	}
}
export type Sheet = { name: string; text: string };

const MAX_UNPACKED = 60 * 1024 * 1024;
const MAX_COLUMNS = 200;
const END_OF_DIRECTORY = 0x06054b50;
const DIRECTORY_ENTRY = 0x02014b50;
const LOCAL_ENTRY = 0x04034b50;

type Entry = { method: number; packed: number; offset: number };

function listEntries(bytes: Uint8Array): Map<string, Entry> {
	const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
	if (bytes.length < 22) throw new WorkbookError("broken");
	if (view.getUint32(0) === 0xd0cf11e0) throw new WorkbookError("old");
	let end = bytes.length - 22;
	// 末尾の注釈は最大 65,535 バイト
	const stop = Math.max(0, end - 65_535);
	while (end > stop && view.getUint32(end, true) !== END_OF_DIRECTORY) end -= 1;
	if (view.getUint32(end, true) !== END_OF_DIRECTORY) throw new WorkbookError("broken");
	const entries = new Map<string, Entry>();
	const decoder = new TextDecoder();
	let at = view.getUint32(end + 16, true);
	for (let left = view.getUint16(end + 10, true); left > 0; left -= 1) {
		if (at + 46 > bytes.length || view.getUint32(at, true) !== DIRECTORY_ENTRY) throw new WorkbookError("broken");
		const nameLength = view.getUint16(at + 28, true);
		entries.set(decoder.decode(bytes.subarray(at + 46, at + 46 + nameLength)), {
			method: view.getUint16(at + 10, true),
			packed: view.getUint32(at + 20, true),
			offset: view.getUint32(at + 42, true),
		});
		at += 46 + nameLength + view.getUint16(at + 30, true) + view.getUint16(at + 32, true);
	}
	return entries;
}

class Archive {
	private readonly entries: Map<string, Entry>;
	private unpacked = 0;
	constructor(private readonly bytes: Uint8Array) {
		this.entries = listEntries(bytes);
	}

	async xml(name: string): Promise<Document | null> {
		const entry = this.entries.get(name);
		if (!entry) return null;
		const text = new TextDecoder().decode(await this.unpack(entry));
		const document = new DOMParser().parseFromString(text, "application/xml");
		if (document.getElementsByTagName("parsererror").length > 0) throw new WorkbookError("broken");
		return document;
	}

	private async unpack({ method, packed, offset }: Entry): Promise<Uint8Array> {
		const view = new DataView(this.bytes.buffer, this.bytes.byteOffset, this.bytes.byteLength);
		if (offset + 30 > this.bytes.length || view.getUint32(offset, true) !== LOCAL_ENTRY)
			throw new WorkbookError("broken");
		const start = offset + 30 + view.getUint16(offset + 26, true) + view.getUint16(offset + 28, true);
		const data = this.bytes.subarray(start, start + packed);
		if (method === 0) {
			this.count(data.length);
			return data;
		}
		if (method !== 8) throw new WorkbookError("broken");
		const chunks: Uint8Array[] = [];
		let size = 0;
		const reader = new Response(data as BodyInit)
			.body!.pipeThrough(new DecompressionStream("deflate-raw"))
			.getReader() as ReadableStreamDefaultReader<Uint8Array>;
		for (;;) {
			const { done, value } = await reader.read().catch(() => {
				throw new WorkbookError("broken");
			});
			if (done) break;
			this.count(value.length);
			chunks.push(value);
			size += value.length;
		}
		const whole = new Uint8Array(size);
		let at = 0;
		for (const chunk of chunks) {
			whole.set(chunk, at);
			at += chunk.length;
		}
		return whole;
	}
	private count(size: number): void {
		this.unpacked += size;
		if (this.unpacked > MAX_UNPACKED) throw new WorkbookError("too_large");
	}
}

const all = (parent: Document | Element, name: string) => [...parent.getElementsByTagNameNS("*", name)];
/** 文字の並び。ふりがな（rPh）は、セルに表示される文字に含めない */
const textOf = (parent: Element) =>
	all(parent, "t")
		.filter((node) => (node.parentNode as Element | null)?.localName !== "rPh")
		.map((node) => node.textContent ?? "")
		.join("");
/** «B12» → 1 */
function columnOf(reference: string): number {
	let column = 0;
	for (const char of /^[A-Z]+/.exec(reference)?.[0] ?? "") column = column * 26 + char.charCodeAt(0) - 64;
	return column - 1;
}
/** 計算の誤差（1199.9999999999998）を除く */
const numberText = (raw: string) => {
	const value = Number(raw);
	return raw === "" || !Number.isFinite(value) ? raw : String(Number(value.toPrecision(12)));
};
const cellText = (cell: Element, shared: readonly string[]): string => {
	const type = cell.getAttribute("t") ?? "n";
	if (type === "inlineStr") return textOf(cell);
	const value = all(cell, "v")[0]?.textContent ?? "";
	if (type === "s") return shared[Number(value)] ?? "";
	// 計算の結果がエラー（#REF! など）の欄は、空として読む
	if (type === "e") return "";
	return type === "n" ? numberText(value) : value;
};
const quoted = (text: string) => (/["\t\r\n]/.test(text) ? `"${text.replaceAll('"', '""')}"` : text);

function sheetText(document: Document, shared: readonly string[]): string {
	const lines: string[] = [];
	for (const row of all(document, "row")) {
		const cells: string[] = [];
		for (const cell of all(row, "c")) {
			const reference = cell.getAttribute("r");
			const column = reference ? columnOf(reference) : cells.length;
			if (column < 0 || column >= MAX_COLUMNS) continue;
			while (cells.length < column) cells.push("");
			cells[column] = cellText(cell, shared);
		}
		// 途中の空の行も数える。読み取れない行の案内を、表計算ソフトの行の番号と一致させる
		const rowNo = Number(row.getAttribute("r")) || lines.length + 1;
		while (lines.length < rowNo - 1 && lines.length < 100_000) lines.push("");
		lines.push(cells.map(quoted).join("\t"));
	}
	return lines.join("\n");
}

const isVisible = (sheet: Element) => !["hidden", "veryHidden"].includes(sheet.getAttribute("state") ?? "");

/** 表示されているシートを、並んでいる順に返す。内容のないシートは除く */
export async function readWorkbook(bytes: Uint8Array): Promise<Sheet[]> {
	const archive = new Archive(bytes);
	const workbook = await archive.xml("xl/workbook.xml");
	const relations = await archive.xml("xl/_rels/workbook.xml.rels");
	if (!workbook || !relations) throw new WorkbookError("broken");
	const targets = new Map(
		all(relations, "Relationship").map((one) => [one.getAttribute("Id"), one.getAttribute("Target") ?? ""]),
	);
	const strings = await archive.xml("xl/sharedStrings.xml");
	const shared = strings ? all(strings, "si").map(textOf) : [];
	const sheets: Sheet[] = [];
	for (const sheet of all(workbook, "sheet").filter(isVisible)) {
		const id = [...sheet.attributes].find(({ localName, prefix }) => localName === "id" && prefix)?.value ?? null;
		const target = targets.get(id);
		if (!target) continue;
		const document = await archive.xml(target.startsWith("/") ? target.slice(1) : `xl/${target}`);
		if (!document) continue;
		const text = sheetText(document, shared);
		if (text.trim() !== "") sheets.push({ name: sheet.getAttribute("name") ?? "", text });
	}
	return sheets;
}
