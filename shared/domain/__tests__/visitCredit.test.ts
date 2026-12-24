import test from "node:test";
import assert from "node:assert/strict";
import { reversalAmount } from "../billing";
import {
	confirmDateOf,
	type CouponVisit,
	judgeVisits,
	planVisitCredits,
	type VisitCreditRow,
	type VisitRules,
} from "../visitCredit";

// 額も閾値も架空の値
const rules: VisitRules = { repeatDays: 60, review: null };
const visit = (useId: string, extra: Partial<CouponVisit> = {}): CouponVisit => ({
	useId,
	userId: `user-${useId}`,
	serviceDate: "2027-01-10",
	isUsed: true,
	settledMs: null,
	isOwnStore: false,
	accountAgeDays: 400,
	...extra,
});
const reasons = (visits: CouponVisit[], use: VisitRules = rules) =>
	Object.fromEntries(
		[...judgeVisits(visits, use, "2027-01-01")].map(([id, verdict]) => [
			id,
			verdict.state === "credit" ? "credit" : verdict.reason,
		]),
	);

test("会員でない人・自店のメンバー・契約の前・同じ人の期間内の来店は数えない", () => {
	assert.deepEqual(
		reasons([
			visit("a"),
			visit("b", { userId: null }),
			visit("c", { isOwnStore: true }),
			visit("d", { serviceDate: "2026-12-31" }),
			visit("e", { userId: "user-a", serviceDate: "2027-03-10" }),
			visit("f", { userId: "user-a", serviceDate: "2027-03-11" }),
			visit("g", { isUsed: false }),
		]),
		{ a: "credit", b: "not_member", c: "own_store", d: "before_contract", e: "repeat", f: "credit" },
	);
	// 使われなかった組は、次の来店の «期間内» に数えない
	assert.deepEqual(
		reasons([visit("a", { isUsed: false }), visit("b", { userId: "user-a", serviceDate: "2027-01-11" })]),
		{ b: "credit" },
	);
});

test("自動の保留: 新しい会員が多い月と、会計が続けざまに済んだ組", () => {
	const review = { newAccountDays: 7, newAccountShareBp: 5000, newAccountMin: 2, rapidMinutes: 3, rapidCount: 3 };
	const fresh = (id: string, extra: Partial<CouponVisit> = {}) => visit(id, { accountAgeDays: 1, ...extra });
	assert.deepEqual(reasons([fresh("a"), fresh("b"), visit("c"), visit("d")], { ...rules, review }), {
		a: "new_accounts",
		b: "new_accounts",
		c: "credit",
		d: "credit",
	});
	assert.equal(reasons([fresh("a"), visit("b"), visit("c")], { ...rules, review }).a, "credit");
	const at = (id: string, minute: number) => visit(id, { settledMs: minute * 60_000 });
	assert.deepEqual(reasons([at("a", 0), at("b", 1), at("c", 3), at("d", 7)], { ...rules, review }), {
		a: "rapid",
		b: "rapid",
		c: "rapid",
		d: "credit",
	});
});

const plan = (
	visits: CouponVisit[],
	rows: VisitCreditRow[],
	extra: { today?: string; openPeriod?: string; used?: [string, number][] } = {},
) =>
	planVisitCredits({
		today: extra.today ?? "2027-02-04",
		openPeriod: extra.openPeriod ?? "2027-02-01",
		amountMinor: 40,
		visits,
		verdicts: judgeVisits(visits, rules, "2027-01-01"),
		rows,
		usedByPeriod: new Map(extra.used ?? []),
	});
const row = (useId: string, extra: Partial<VisitCreditRow> = {}): VisitCreditRow => ({
	useId,
	period: "2027-02-01",
	kind: "visit_credit",
	amountMinor: 40,
	...extra,
});

test("来店の翌月 4 日から確定し、2 回目は何も足さない", () => {
	assert.deepEqual([confirmDateOf("2027-01-31"), confirmDateOf("2027-12-01")], ["2027-02-04", "2028-01-04"]);
	assert.deepEqual(plan([visit("a")], [], { today: "2027-02-03" }), []);
	const first = plan([visit("a")], []);
	assert.deepEqual(first, [row("a")]);
	assert.deepEqual(plan([visit("a")], first), []);
});

test("請求の確定前の取り消しは、同じ月で打ち消す。取り消しの取り消しは元へ戻す", () => {
	const gone = [visit("a", { isUsed: false })];
	const cancelled = plan(gone, [row("a")]);
	assert.deepEqual(cancelled, [row("a", { kind: "reversal", amountMinor: -40 })]);
	const rows = [row("a"), ...cancelled];
	assert.deepEqual(plan(gone, rows), []);
	assert.deepEqual(plan([visit("a")], rows), [row("a")]);
});

test("確定後の取り消しは、実際に差し引いた差額だけを次の月に足す", () => {
	const rows = ["a", "b", "c"].map((id) => row(id));
	const next = { today: "2027-02-20", openPeriod: "2027-03-01" };
	const without = (...ids: string[]) => ["a", "b", "c"].map((id) => visit(id, { isUsed: !ids.includes(id) }));
	const amounts = (used: number, ...ids: string[]) =>
		plan(without(...ids), rows, { ...next, used: [["2027-02-01", used]] }).map((entry) => [
			entry.period,
			entry.amountMinor,
		]);
	// 120 を全部引けていた月
	assert.deepEqual(amounts(120, "a"), [["2027-03-01", -40]]);
	assert.deepEqual(
		amounts(120, "a", "b", "c").map(([, amount]) => amount),
		[-40, -40, -40],
	);
	// 上限の 90 までしか引けていなかった月。3 組とも取り消されても、足すのは引いた 90 まで
	assert.deepEqual(
		amounts(90, "a").map(([, amount]) => amount),
		[-10],
	);
	assert.deepEqual(
		amounts(90, "a", "b", "c").map(([, amount]) => amount),
		[-10, -40, -40],
	);
	assert.deepEqual(
		amounts(0, "a").map(([, amount]) => amount),
		[0],
	);
	assert.equal(reversalAmount({ earnedMinor: 120, capMinor: 90 }, 40), 10);
});

test("確定後に 1 組ずつ別の日に取り消されても、合計は引いた額を越えない", () => {
	const rows = ["a", "b", "c"].map((id) => row(id));
	const next = { openPeriod: "2027-03-01", used: [["2027-02-01", 90]] as [string, number][] };
	const gone: string[] = [];
	for (const id of ["a", "b", "c"]) {
		gone.push(id);
		const visits = ["a", "b", "c"].map((entry) => visit(entry, { isUsed: !gone.includes(entry) }));
		rows.push(...plan(visits, rows, next));
	}
	const total = rows.filter((entry) => entry.kind === "reversal").reduce((sum, entry) => sum + entry.amountMinor, 0);
	assert.equal(total, -90);
});

test("運営が還元しないと決めた組（0 円の行）は、あとから足されない", () => {
	const declined = [row("a", { amountMinor: 0 })];
	assert.deepEqual(plan([visit("a")], declined), []);
	assert.deepEqual(plan([visit("a", { isUsed: false })], declined), [row("a", { kind: "reversal", amountMinor: 0 })]);
});
