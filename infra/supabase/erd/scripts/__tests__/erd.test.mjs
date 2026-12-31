// #2357 ER 図の検査と差分の判定の試験。
//   node --test infra/supabase/erd/scripts/__tests__/*.test.mjs
// 実際の migration を適用した DB を使う。PostgreSQL が無い環境では、省略せずに失敗する。

import assert from "node:assert/strict";
import { cpSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import test, { before, describe } from "node:test";

import { findProblems } from "../lib/check.mjs";
import { ERD_DIR, ROOT, readDefinitions, withServer } from "../lib/definitions.mjs";
import { buildModel } from "../lib/model.mjs";
import { buildPage } from "../lib/page.mjs";
import { readAreas, readDictionary } from "../lib/source.mjs";

/** 今の migration の後に適用する、試験用の変更 */
const EXTRA_MIGRATION = `
CREATE TABLE booking.erd_test_notes (
	id uuid PRIMARY KEY,
	reservation_id uuid NOT NULL REFERENCES booking.reservations (id) ON DELETE CASCADE
);
ALTER TABLE booking.reservations ADD COLUMN erd_test_channel text CHECK (erd_test_channel IN ('app', 'web'));
ALTER TABLE booking.reservations ALTER COLUMN party_size SET DEFAULT 2;
ALTER TABLE booking.guests DROP COLUMN company;
DROP TABLE booking.waitlist CASCADE;
`;

let current;
let altered;
before(() => {
	const dir = mkdtempSync(path.join(os.tmpdir(), "nb-erd-test-"));
	try {
		cpSync(path.join(ROOT, "infra/supabase/migrations"), dir, { recursive: true });
		writeFileSync(path.join(dir, "99991231T0000_erd_test.sql"), EXTRA_MIGRATION);
		withServer((env) => {
			current = readDefinitions(undefined, env);
			altered = readDefinitions(undefined, env, dir);
		});
	} finally {
		rmSync(dir, { recursive: true, force: true });
	}
});

/** コミットされている原本。試験ごとに書き換えるため、毎回読み込む */
const source = () => ({
	dictionary: readDictionary(),
	areas: readAreas(),
	readme: readFileSync(path.join(ERD_DIR, "README.md"), "utf8"),
});

describe("db:erd:check", () => {
	test("コミットされている原本と README.md は、migration と一致する", () => {
		assert.deepEqual(findProblems({ ...current, ...source() }), []);
	});

	test("表を追加して説明を書かない場合は、失敗する", () => {
		const problems = findProblems({ ...altered, ...source() });
		assert.ok(problems.includes("dictionary/booking.json の erd_test_notes: 説明の無い表（列は 2 件）"));
		assert.ok(problems.includes("areas.json: どの図にも含まれない表 booking.erd_test_notes"));
	});

	test("列を追加して説明を書かない場合は、失敗する", () => {
		const problems = findProblems({ ...altered, ...source() });
		assert.ok(problems.includes("dictionary/booking.json の reservations: 説明の無い列 erd_test_channel"));
	});

	test("廃止した表・列の説明が残っている場合は、失敗する", () => {
		const problems = findProblems({ ...altered, ...source() });
		assert.ok(problems.includes("dictionary/booking.json の waitlist: 定義に無い表の説明が残っている"));
		assert.ok(problems.includes("dictionary/booking.json の guests: 定義に無い列の説明が残っている company"));
	});

	for (const [label, remove, expected] of [
		["表の説明", (entry) => delete entry.description, "説明（description）が無い"],
		["表の理由が空白", (entry) => (entry.reason = " "), "理由（reason）が無い"],
		["個人情報の有無", (entry) => delete entry.personalData, "個人情報の有無（personalData）が true・false ではない"],
		["列の説明", (entry) => delete entry.columns.party_size, "説明の無い列 party_size"],
	])
		test(`${label}を 1 つ消した場合は、その 1 件だけで失敗する`, () => {
			const edited = source();
			remove(edited.dictionary["booking.reservations"]);
			assert.deepEqual(findProblems({ ...current, ...edited }), [
				`dictionary/booking.json の reservations: ${expected}`,
			]);
		});

	test("説明を変更して README.md を更新しない場合は、失敗する", () => {
		const edited = source();
		edited.dictionary["booking.reservations"].columns.code.name = "別の名前";
		assert.deepEqual(findProblems({ ...current, ...edited }), [
			"README.md: 図が最新の定義と一致しない。pnpm db:erd を実行してコミットする",
		]);
	});
});

describe("差分の判定", () => {
	const compare = (base, head) => {
		const { dictionary, areas } = source();
		return buildModel({
			head: { ...head, dictionary, areas },
			base: { ...base, dictionary, areas },
			fallback: { dictionary, areas },
		});
	};
	const changeOf = (table, column) => table.columns.find((c) => c.id === column)?.change;

	test("同じ定義では、変更が 0 件になる", () => {
		const { counts } = compare(current, current);
		assert.deepEqual([counts.added, counts.changed, counts.removed], [0, 0, 0]);
	});

	test("表と列の追加・変更・廃止を区別する", () => {
		const { tables, counts } = compare(current, altered);
		assert.equal(tables["booking.erd_test_notes"].status, "added");
		assert.equal(tables["booking.waitlist"].status, "removed");
		const reservations = tables["booking.reservations"];
		assert.equal(reservations.status, "changed");
		assert.equal(changeOf(reservations, "erd_test_channel"), "added");
		assert.equal(changeOf(reservations, "party_size"), "changed");
		assert.equal(changeOf(reservations, "code"), undefined);
		assert.ok(reservations.rules.some((r) => r.change === "added" && r.text.includes("erd_test_channel")));
		assert.equal(changeOf(tables["booking.guests"], "company"), "removed");
		assert.deepEqual([counts.added, counts.removed, counts.addedColumns, counts.removedColumns], [1, 1, 1, 1]);
	});

	test("参照先と、参照先を削除したときの動作を読み取る", () => {
		const [link] = compare(current, altered).tables["booking.erd_test_notes"].links;
		assert.deepEqual([link.to, link.onDelete, link.required], ["booking.reservations", "この行も削除", true]);
	});
});

test("同じ機械のサーバー以外には接続しない", () => {
	const previous = process.env.PGHOST;
	process.env.PGHOST = "db.example.com";
	try {
		assert.throws(() => withServer(() => assert.fail("接続した")), /同じ機械のサーバーではない/);
	} finally {
		if (previous === undefined) delete process.env.PGHOST;
		else process.env.PGHOST = previous;
	}
});

test("HTML は 1 つのファイルで完結し、外部を読み込まない", () => {
	const { dictionary, areas } = source();
	const html = buildPage(buildModel({ head: { ...current, dictionary, areas }, fallback: { dictionary, areas } }));
	assert.doesNotMatch(html, /<(?:script|img|iframe)[^>]+src=|<link[^>]+href=|@import|url\(\s*["']?https?:/);
});
