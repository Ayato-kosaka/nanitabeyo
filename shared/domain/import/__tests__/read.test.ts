import assert from "node:assert/strict";
import test from "node:test";
import { detectDelimiter, readTable } from "../read";
import { cpuMs, read, toShiftJis } from "./helpers";

const GUESTS = `お客様名,電話番号,備考\r\n見本 花子,09000000001,窓ぎわ\r\n見本 太郎,09000000002,\r\n`;

test("UTF-8・BOM つき・Shift_JIS・UTF-16 を、聞かずに見分ける", () => {
	const utf8 = new TextEncoder().encode(GUESTS);
	const cases = [
		[utf8, "utf-8"],
		[new TextEncoder().encode(`\ufeff${GUESTS}`), "utf-8"],
		[toShiftJis(GUESTS), "shift_jis"],
		[
			Uint8Array.from([0xff, 0xfe, ...[...GUESTS].flatMap((c) => [c.charCodeAt(0) & 255, c.charCodeAt(0) >> 8])]),
			"utf-16le",
		],
		[Uint8Array.from([...GUESTS].flatMap((c) => [c.charCodeAt(0) & 255, c.charCodeAt(0) >> 8])), "utf-16le"],
	] as const;
	for (const [bytes, encoding] of cases) {
		const table = read(bytes);
		assert.equal(table.encoding, encoding);
		assert.deepEqual(table.headers, ["お客様名", "電話番号", "備考"]);
		assert.deepEqual(table.rows[0], { rowNo: 2, cells: ["見本 花子", "09000000001", "窓ぎわ"] });
	}
});

test("Shift_JIS の «表»«ソ»（2 文字目が \\ や | と同じバイト）で欄が割れない", () => {
	const table = read(toShiftJis("氏名,備考\n表 ソノ子,予約は表で\n髙橋 能子,十\n"));
	assert.equal(table.encoding, "shift_jis");
	assert.deepEqual(
		table.rows.map(({ cells }) => cells),
		[
			["表 ソノ子", "予約は表で"],
			["髙橋 能子", "十"],
		],
	);
});

test("Shift_JIS に読めない 1 バイトが混じっても、全部を断らない", () => {
	const bytes = toShiftJis(GUESTS);
	const broken = Uint8Array.from([...bytes, 0x81]);
	const table = read(broken);
	assert.equal(table.encoding, "shift_jis");
	assert.ok(table.brokenChars > 0);
});

test("引用符・欄の中の改行・区切り・二重の引用符を読む", () => {
	const table = read(`氏名,備考,電話\n"見本 花子","1 行目\n2 行目, ""窓ぎわ""",090-0000-0001\n見本 太郎,,\n`);
	assert.deepEqual(table.rows[0].cells, ["見本 花子", '1 行目\n2 行目, "窓ぎわ"', "090-0000-0001"]);
	assert.equal(table.rows[1].rowNo, 3);
});

test("閉じていない引用符があっても、残りの行を飲み込まない", () => {
	const lines = Array.from({ length: 300 }, (_, i) => `客${i},0900000${String(i).padStart(4, "0")},"メモ${i}"`);
	lines[10] = `客10,09000000010,"閉じ忘れ`;
	lines[20] = `客20,09000000020,"彼は "鈴木" です"`;
	const table = read(`氏名,電話,備考\n${lines.join("\n")}\n`);
	assert.equal(table.rows.length, 300);
	assert.equal(table.rows[10].cells[2], '"閉じ忘れ');
	assert.equal(table.rows[11].cells[0], "客11");
	assert.equal(table.rows[20].cells[2], '彼は "鈴木" です');
	assert.deepEqual(table.unclosedQuoteRowNos, [12]);
});

test("題・出力日・空行・途中の見出し・合計の行を外し、数を残す", () => {
	const table = read(
		[
			"顧客一覧,,",
			"出力日: 2026/12/01,,",
			",,",
			"氏名,電話番号,来店回数",
			"見本 花子,09000000001,3",
			",,",
			"氏名,電話番号,来店回数",
			"計 太郎,09000000002,1",
			"合計,2件,",
		].join("\n"),
	);
	assert.equal(table.headerRowNo, 4);
	assert.deepEqual(
		table.rows.map(({ rowNo }) => rowNo),
		[5, 8],
	);
	assert.deepEqual(table.counts, { total: 9, data: 2, header: 1, before: 2, blank: 2, footer: 1, repeatedHeader: 1 });
});

test("表計算ソフトからの貼り付け（タブ）と、; | の区切りを見分ける", () => {
	assert.equal(read("氏名\t電話\n見本 花子\t090-0000-0001").delimiter, "\t");
	assert.equal(read("氏名\t備考\n見本 花子\tえび、かに, そば\n見本 太郎\ta,b,c").delimiter, "\t");
	assert.equal(detectDelimiter("氏名;電話\n見本 花子;0900\n"), ";");
	assert.equal(detectDelimiter("氏名|電話\n見本 花子|0900\n"), "|");
	assert.equal(read("氏名\n見本 花子\n見本 太郎").rows.length, 2);
});

test("見出しの無いファイルは、1 行目から中身として読む", () => {
	const table = read("見本 花子,090-0000-0001,3\n見本 太郎,090-0000-0002,1\n");
	assert.equal(table.headerRowNo, null);
	assert.equal(table.rows.length, 2);
	assert.deepEqual(table.headers, ["", "", ""]);
});

test("見出しの行を店が指定し直せる", () => {
	const csv = "a,b\n見本 花子,1\n見本 太郎,2\n";
	assert.equal(read(csv, { headerRowNo: null }).rows.length, 3);
	const table = read(csv, { headerRowNo: 2 });
	assert.deepEqual(table.headers, ["見本 花子", "1"]);
	assert.equal(table.counts.before, 1);
});

test("1 行だけ欄が多くても列を増やさない", () => {
	const rows = Array.from({ length: 30 }, (_, i) => `客${i},メモ`);
	rows[4] = "客4,メモ,割れた,住所";
	const table = read(`氏名,備考\n${rows.join("\n")}`);
	assert.equal(table.headers.length, 2);
	assert.equal(table.rows[4].cells.length, 4);
});

test("表計算ソフトの保存形式・PDF・写真・Web ページ・空を、理由つきで断る", () => {
	const reasonOf = (input: string | Uint8Array) => {
		const result = readTable(input);
		return result.ok ? "ok" : result.reason;
	};
	assert.equal(reasonOf(Uint8Array.from([0x50, 0x4b, 0x03, 0x04, 1, 2])), "spreadsheet_file");
	assert.equal(reasonOf(Uint8Array.from([0xd0, 0xcf, 0x11, 0xe0, 1])), "spreadsheet_file");
	assert.equal(reasonOf(Uint8Array.from([0x25, 0x50, 0x44, 0x46, 0x2d])), "pdf_file");
	let seed = 7;
	const noise = Uint8Array.from({ length: 4000 }, () => (seed = (seed * 48271) % 2147483647) & 255);
	assert.equal(reasonOf(Uint8Array.from([0xff, 0xd8, 0xff, 0xe0, ...noise])), "not_text");
	assert.equal(reasonOf(Uint8Array.from([0x89, 0x50, 0x4e, 0x47, ...noise])), "not_text");
	assert.equal(reasonOf("<html><table><tr><td>氏名</td></tr></table></html>"), "html_file");
	assert.equal(reasonOf(""), "empty");
	assert.equal(reasonOf(" \n\n"), "empty");
	assert.equal(reasonOf("氏名,電話番号\n"), "no_data");
	assert.equal(reasonOf(`氏名,電話\n${"客,1\n".repeat(50_001)}`), "too_many_rows");
});

test("5 万行を 2 秒以内に読む", () => {
	const line = (i: number) =>
		`${i},"見本 花子${i}",ミホン ハナコ,090${String(i).padStart(8, "0")},guest${i}@example.com,1990/1/${(i % 28) + 1},"えび、そば","窓ぎわ, 静かな席 ""奥"" ",${i % 40},2026/11/${(i % 28) + 1}`;
	const csv = `顧客番号,氏名,フリガナ,電話番号,メール,生年月日,アレルギー,備考,来店回数,最終来店日\n${Array.from({ length: 50_000 }, (_, i) => line(i)).join("\r\n")}`;
	for (const bytes of [new TextEncoder().encode(csv), toShiftJis(csv)]) {
		let table = read(bytes);
		// ほかの検査と同時に流れる機械でも揺れないように、3 回のうち一番速い回で見る
		let elapsed = Infinity;
		for (let i = 0; i < 3; i += 1) {
			const start = cpuMs();
			table = read(bytes);
			elapsed = Math.min(elapsed, cpuMs() - start);
		}
		assert.equal(table.rows.length, 50_000);
		assert.equal(table.rows[49_999].cells[7], '窓ぎわ, 静かな席 "奥" ');
		assert.ok(elapsed < 2000, `${Math.round(elapsed)} ミリ秒かかった`);
	}
});

test("引用符が壊れ続けるファイルでも、いつまでも読み続けない", () => {
	const csv = `氏名,備考\n${Array.from({ length: 50_000 }, (_, i) => `客${i},"壊れた${i} x"y`).join("\n")}`;
	const start = cpuMs();
	const table = read(csv);
	assert.equal(table.counts.data, 50_000);
	assert.ok(cpuMs() - start < 2000);
});

test("合計の行は、ちょうど «合計» と書いてあり、ほかが数だけのときに外す", () => {
	const table = read(
		[
			"氏名,電話番号,備考",
			"計 太郎,09000000001,",
			"見本 花子,,合計で 3 回来店",
			"合計 花子,09000000002,",
			"総計,120,",
		].join("\n"),
	);
	assert.deepEqual(
		table.rows.map(({ rowNo }) => rowNo),
		[2, 3, 4],
	);
	assert.equal(table.counts.footer, 1);
	const menu = read("品名,価格\nサラダ,880\n合計3品の盛り合わせ,1500\n合計,2380\n");
	assert.equal(menu.rows.length, 2);
});

test("見出しの無いファイルの 1 行目の客を、見出しとして捨てない", () => {
	for (const csv of [
		"見本 花子,常連,窓ぎわ\n見本 太郎,新規,\n鈴木 次郎,常連,左きき\n",
		"見本 花子,見本市\n鈴木 次郎,見本市\n見本 太郎,別の市\n",
		"見本花子,メモ,3\n見本太郎,,1\n",
	]) {
		const table = read(csv, { kind: "guests" });
		assert.equal(table.headerRowNo, null, csv);
		assert.ok(table.rows[0].cells[0].startsWith("見本"));
	}
	// どの行も «電話» «コース» と見出しの言葉を持つ。最後の行を見出しに選んで «中身なし» にしない
	for (const rows of [2, 3, 8]) {
		const names = ["花子", "太郎", "次郎", "三郎", "四郎", "五郎", "六郎", "七郎"].slice(0, rows);
		const csv = names.map((name) => `見本 ${name},電話,コース,その他,VIP`).join("\n");
		const table = read(csv, { kind: "future_reservations" });
		assert.deepEqual([table.headerRowNo, table.rows.length], [null, rows]);
	}
	// 見出しの言葉が半分以上ある行でも、«なし» や、上下に続く名前があれば客の行
	for (const csv of [
		"見本花子,電話,なし,VIP\n見本太郎,メール,左きき,\n鈴木,,,常連\n",
		"見本 花子,電話,VIP\n見本 太郎,,左きき\n鈴木 次郎,メール,\n",
		"見本花子,窓ぎわ,\n見本太郎,,左きき\n鈴木,電話,VIP\n",
		"見本花子,電話,VIP\n見本太郎,電話,\n鈴木,電話,コース\n見本次郎,窓ぎわ,\n",
	]) {
		const table = read(csv, { kind: "guests" });
		assert.deepEqual([table.headerRowNo, table.rows.length], [null, csv.trim().split("\n").length], csv);
	}
	// 知らない言葉でも、見出しだけの行は見出しとして読む
	assert.equal(read("会員さま,お電話,ひとこと\n見本 花子,09000000001,窓ぎわ\n見本 太郎,09000000002,\n").headerRowNo, 1);
});

test("文字コード: Shift_JIS と EUC-JP を取り違えない", () => {
	const table = read(
		toShiftJis("氏名,フリガナ,電話番号\n見本 花子,ﾐﾎﾝ ﾊﾅｺ,09000000001\n鈴木 次郎,ｽｽﾞｷ ｼﾞﾛｳ,09000000002\n"),
	);
	assert.deepEqual([table.encoding, table.rows[0].cells[1]], ["shift_jis", "ﾐﾎﾝ ﾊﾅｺ"]);
	// 半角カナだけの表は、EUC-JP の漢字としても読めてしまう
	const kana = read(toShiftJis("ﾅﾏｴ,ﾃﾞﾝﾜ\nﾐﾎﾝ ﾊﾅｺ,09000000001\nｽｽﾞｷ ｼﾞﾛｳ,09000000002\n"));
	assert.deepEqual([kana.encoding, kana.rows[0].cells[0]], ["shift_jis", "ﾐﾎﾝ ﾊﾅｺ"]);
});

test("閉じ忘れの引用符: 次の行にある別の引用符と組にして、行を飲み込まない", () => {
	const table = read(
		`氏名,備考,電話\n見本 花子,"窓ぎわ,09000000001\n見本 太郎,"静か, 奥",09000000002\n鈴木 次郎,,09000000003\n`,
	);
	assert.deepEqual(
		table.rows.map(({ cells }) => cells[0]),
		["見本 花子", "見本 太郎", "鈴木 次郎"],
	);
	assert.deepEqual(table.unclosedQuoteRowNos, [2]);
	// 改行の入った欄は、これまで通り 1 つの欄
	assert.equal(read(`氏名,備考\n見本 花子,"1 行目\n2 行目, 続き"\n見本 太郎,\n`).rows.length, 2);
});

test("見出しと同じ言葉を値に書く列（VIP・定休日）があっても、見出しを見落とさない", () => {
	for (const [csv, kind] of [
		["氏名,謎の列,VIP\n見本 花子,あ,VIP\n見本 太郎,い,VIP\n", "guests"],
		["曜日,開店,閉店,定休日\n月,,,定休日\n", "hours"],
		["品名,価格,税込\nサラダ,800,税込\nスープ,500,税込\n", "menus"],
	] as const)
		assert.equal(read(csv, { kind }).headerRowNo, 1, csv);
	// 見出しの無い営業時間の表は、1 行目の «月,定休日» を見出しにしない
	assert.equal(read("月,定休日\n火,定休日\n水,11:00-14:00\n", { kind: "hours" }).headerRowNo, null);
});
