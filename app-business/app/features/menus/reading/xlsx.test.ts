import { deflateRawSync } from "node:zlib";
import { describe, expect, it } from "vitest";
import { readWorkbook } from "./xlsx";

const NS = 'xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main"';
const RELATION = 'xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships"';

/** 検査に使わない欄（CRC・日時）を 0 にした zip */
function zip(files: Record<string, string>, isStored = false): Uint8Array {
	const encoder = new TextEncoder();
	const parts: Uint8Array[] = [];
	const directory: Uint8Array[] = [];
	let at = 0;
	const push = (list: Uint8Array[], bytes: Uint8Array) => list.push(bytes);
	for (const [name, text] of Object.entries(files)) {
		const nameBytes = encoder.encode(name);
		const raw = encoder.encode(text);
		const data = isStored ? raw : new Uint8Array(deflateRawSync(raw));
		const local = new DataView(new ArrayBuffer(30));
		local.setUint32(0, 0x04034b50, true);
		local.setUint16(8, isStored ? 0 : 8, true);
		local.setUint32(18, data.length, true);
		local.setUint32(22, raw.length, true);
		local.setUint16(26, nameBytes.length, true);
		const entry = new DataView(new ArrayBuffer(46));
		entry.setUint32(0, 0x02014b50, true);
		entry.setUint16(10, isStored ? 0 : 8, true);
		entry.setUint32(20, data.length, true);
		entry.setUint32(24, raw.length, true);
		entry.setUint16(28, nameBytes.length, true);
		entry.setUint32(42, at, true);
		for (const bytes of [new Uint8Array(local.buffer), nameBytes, data]) push(parts, bytes);
		for (const bytes of [new Uint8Array(entry.buffer), nameBytes]) push(directory, bytes);
		at += 30 + nameBytes.length + data.length;
	}
	const size = directory.reduce((sum, bytes) => sum + bytes.length, 0);
	const end = new DataView(new ArrayBuffer(22));
	end.setUint32(0, 0x06054b50, true);
	end.setUint16(8, Object.keys(files).length, true);
	end.setUint16(10, Object.keys(files).length, true);
	end.setUint32(12, size, true);
	end.setUint32(16, at, true);
	const all = [...parts, ...directory, new Uint8Array(end.buffer)];
	const whole = new Uint8Array(all.reduce((sum, bytes) => sum + bytes.length, 0));
	let offset = 0;
	for (const bytes of all) {
		whole.set(bytes, offset);
		offset += bytes.length;
	}
	return whole;
}

const sheetXml = (rows: string) => `<worksheet ${NS}><sheetData>${rows}</sheetData></worksheet>`;
const workbook = (sheets: { name: string; rows: string; state?: string }[], strings = "") => ({
	"xl/workbook.xml": `<workbook ${NS} ${RELATION}><sheets>${sheets
		.map(({ name, state }, index) => {
			const visibility = state ? ` state="${state}"` : "";
			return `<sheet name="${name}" sheetId="${index + 1}"${visibility} r:id="rId${index + 1}"/>`;
		})
		.join("")}</sheets></workbook>`,
	"xl/_rels/workbook.xml.rels": `<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">${sheets
		.map((_, index) => `<Relationship Id="rId${index + 1}" Target="worksheets/sheet${index + 1}.xml"/>`)
		.join("")}</Relationships>`,
	"xl/sharedStrings.xml": `<sst ${NS}>${strings}</sst>`,
	...Object.fromEntries(sheets.map(({ rows }, index) => [`xl/worksheets/sheet${index + 1}.xml`, sheetXml(rows)])),
});

describe("表計算のファイル（.xlsx）", () => {
	it("文字・数値・空のセルを、列の位置のとおりに読む。ふりがなは含めない", async () => {
		const strings =
			"<si><t>料理名</t></si><si><t>価格</t></si>" +
			'<si><r><t>鶏の</t></r><r><t>唐揚げ</t></r><rPh sb="0" eb="1"><t>トリ</t></rPh></si>';
		const rows =
			'<row r="1"><c r="A1" t="s"><v>0</v></c><c r="C1" t="s"><v>1</v></c></row>' +
			'<row r="3"><c r="A3" t="s"><v>2</v></c><c r="C3"><v>679.99999999999989</v></c></row>' +
			'<row r="4"><c r="A4" t="inlineStr"><is><t>枝豆</t></is></c><c r="C4" t="str"><v>380円</v></c></row>' +
			'<row r="5"><c r="A5" t="inlineStr"><is><t>2 行の\n名前</t></is></c><c r="C5" t="e"><v>#REF!</v></c></row>';
		const [sheet] = await readWorkbook(zip(workbook([{ name: "メニュー", rows }], strings)));
		expect(sheet).toEqual({
			name: "メニュー",
			text: '料理名\t\t価格\n\n鶏の唐揚げ\t\t680\n枝豆\t\t380円\n"2 行の\n名前"\t\t',
		});
	});
	it("非表示のシートと、内容のないシートは除く", async () => {
		const cell = (text: string) => `<row r="1"><c r="A1" t="inlineStr"><is><t>${text}</t></is></c></row>`;
		const sheets = [
			{ name: "計算用", rows: cell("x"), state: "hidden" },
			{ name: "空", rows: "" },
			{ name: "ランチ", rows: cell("定食") },
			{ name: "ディナー", rows: cell("刺身") },
		];
		expect((await readWorkbook(zip(workbook(sheets), true))).map(({ name }) => name)).toEqual(["ランチ", "ディナー"]);
	});
	it("旧形式（.xls）・パスワード付き・壊れたファイルは、理由を区別する", async () => {
		const old = new Uint8Array(64);
		old.set([0xd0, 0xcf, 0x11, 0xe0]);
		await expect(readWorkbook(old)).rejects.toMatchObject({ reason: "old" });
		await expect(readWorkbook(new TextEncoder().encode("料理名,価格\n枝豆,380\n焼き鳥,190"))).rejects.toMatchObject({
			reason: "broken",
		});
		await expect(readWorkbook(zip({ "a.txt": "x" }))).rejects.toMatchObject({ reason: "broken" });
		const cut = zip(workbook([{ name: "a", rows: "" }]));
		cut.fill(0xff, 60, 90);
		await expect(readWorkbook(cut)).rejects.toMatchObject({ reason: "broken" });
	});
});
