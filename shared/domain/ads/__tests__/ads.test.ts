import test from "node:test";
import assert from "node:assert/strict";
import { BUDGET_STEPS, campaignActions, demandsIn, periodProblem } from "../campaign";
import {
	chargeOf,
	judgeOutcomes,
	parseWeights,
	settle,
	splitByWeight,
	type JudgedOutcome,
	type Outcome,
	type RewardRule,
} from "../rewards";

const rule: RewardRule = {
	creatorRateBp: 7000,
	surchargeBp: 360,
	weights: { map_open: 1, reservation: 5, visit: 20 },
	capPerOutcomeMinor: null,
	capPerCreatorBp: null,
};
const DAY = Date.parse("2026-12-01T10:00:00Z");
let serial = 0;
const outcome = (extra: Partial<Outcome> = {}): Outcome => ({
	id: `o${String((serial += 1)).padStart(4, "0")}`,
	kind: "map_open",
	postId: "p1",
	creatorUserId: "c1",
	actorKey: `guest${serial}`,
	isStoreMember: false,
	isNewAccount: false,
	atMs: DAY + serial * 60_000 * 11,
	date: "2026-12-01",
	invalidReason: null,
	...extra,
});
const reasons = (outcomes: Outcome[]) => judgeOutcomes(outcomes).map(({ reason }) => reason);
const run = (outcomes: Outcome[], extra: Partial<RewardRule> = {}, budgetMinor = 10_000) =>
	settle({
		budgetMinor,
		chargeMinor: chargeOf(budgetMinor, rule),
		rule: { ...rule, ...extra },
		outcomes: judgeOutcomes(outcomes),
	});

test("投稿者本人・店舗の関係者・同じ人の同じ日の 2 回目・取り消しは数えない", () => {
	assert.deepEqual(
		reasons([
			outcome({ actorKey: "c1" }),
			outcome({ isStoreMember: true }),
			outcome({ actorKey: "g" }),
			outcome({ actorKey: "g", postId: "p2" }),
			outcome({ actorKey: "g", kind: "reservation" }),
			outcome({ actorKey: "g", date: "2026-12-02" }),
			outcome({ invalidReason: "undone" }),
			outcome({ invalidReason: "operator" }),
			outcome({ actorKey: null }),
			outcome({ actorKey: null }),
		]),
		["self", "own_store", null, "repeat", null, null, "cancelled", "operator", null, null],
	);
});

test("使い始めた直後の利用者が集中した投稿は、その日の分をすべて除く。3 人までは数える", () => {
	const fresh = (count: number) => Array.from({ length: count }, () => outcome({ isNewAccount: true }));
	assert.deepEqual(reasons(fresh(3)), [null, null, null]);
	assert.deepEqual(reasons(fresh(4)), ["new_account", "new_account", "new_account", "new_account"]);
	// 来店まで進んだ人は、使い始めた直後でも数える
	assert.deepEqual(reasons([...fresh(4), outcome({ isNewAccount: true, kind: "visit" })]).at(-1), null);
});

test("10 分の間に 10 件を超えた «地図» は除き、時間が空けば数え直す", () => {
	const at = (minutes: number) => outcome({ atMs: DAY + minutes * 60_000 });
	const list = [...Array.from({ length: 12 }, (_, index) => at(index / 2)), at(30)];
	const result = reasons(list);
	assert.equal(result.filter((reason) => reason === "burst").length, 2);
	assert.equal(result.at(-1), null);
});

test("分配の合計は、枠とちょうど一致する。順番を入れ替えても結果は同じ", () => {
	const outcomes = ["p1", "p2", "p3"].map((postId) => outcome({ postId, creatorUserId: postId }));
	const result = run(outcomes);
	assert.equal(result.poolMinor, 7000);
	assert.deepEqual(
		result.posts.map(({ amountMinor }) => amountMinor),
		[2334, 2333, 2333],
	);
	assert.equal(result.distributedMinor, 7000);
	assert.equal(result.refundMinor, 0);
	assert.deepEqual(run([...outcomes].reverse()), result);
});

test("どんな重みと枠でも、合計は枠を超えず、足りなくもならない", () => {
	let seed = 7;
	const random = (max: number) => (seed = (seed * 48_271) % 2_147_483_647) % max;
	for (let round = 0; round < 500; round += 1) {
		const parts = Array.from({ length: 1 + random(12) }, (_, index) => ({ id: `p${index}`, weight: random(50) }));
		const total = random(1_000_000);
		const amounts = [...splitByWeight(total, parts).values()];
		const sum = amounts.reduce((all, amount) => all + amount, 0);
		assert.equal(sum, parts.some(({ weight }) => weight > 0) ? total : 0);
		assert.ok(amounts.every((amount) => amount >= 0));
	}
});

test("成果が 0 件なら、支払った全額を返す", () => {
	assert.equal(chargeOf(10_000, rule), 10_360);
	const nothing = run([outcome({ actorKey: "c1" })]);
	assert.deepEqual([nothing.distributedMinor, nothing.refundMinor, nothing.posts], [0, 10_360, []]);
});

test("成果 1 件と 1 人あたりの上限で余った額は、ほかの投稿者へ回さず店舗へ返す", () => {
	const visits = [
		outcome({ kind: "visit" }),
		outcome({ kind: "visit", postId: "p2" }),
		outcome({ kind: "visit", postId: "p3", creatorUserId: "c3" }),
	];
	const perOutcome = run(visits, { capPerOutcomeMinor: 1000 });
	assert.deepEqual([perOutcome.distributedMinor, perOutcome.refundMinor], [3000, 4000]);
	const perCreator = run(visits, { capPerCreatorBp: 5000 });
	const own = perCreator.posts.filter(({ creatorUserId }) => creatorUserId === "c1");
	assert.equal(
		own.reduce((all, { amountMinor }) => all + amountMinor, 0),
		3500,
	);
	assert.equal(perCreator.distributedMinor + perCreator.refundMinor, 7000);
});

test("点の無い種類は成果にしない。規則の値が壊れていれば 0 点とみなす", () => {
	assert.deepEqual(parseWeights({ visit: 3, map_open: -1, reservation: "5" }), {
		map_open: 0,
		reservation: 0,
		visit: 3,
	});
	assert.deepEqual(parseWeights(null), { map_open: 0, reservation: 0, visit: 0 });
	const judged: JudgedOutcome[] = judgeOutcomes([outcome()]);
	const { distributedMinor } = settle({
		budgetMinor: 100,
		chargeMinor: 100,
		rule: { ...rule, weights: { map_open: 0, reservation: 1, visit: 1 } },
		outcomes: judged,
	});
	assert.equal(distributedMinor, 0);
});

test("広告原資の選択肢は、最低額が 1,000 円のとき 1,000・3,000・5,000・10,000 円になる", () => {
	assert.deepEqual(
		BUDGET_STEPS.map((ratio) => 1000 * ratio),
		[1000, 3000, 5000, 10_000],
	);
});

test("期間の条件", () => {
	const problem = (startsOn: string, endsOn: string) => periodProblem({ startsOn, endsOn }, "2026-12-24");
	assert.equal(problem("2026-12-24", "2027-01-10"), "too_early");
	assert.equal(problem("2026-12-25", "2026-12-30"), "too_short");
	assert.equal(problem("2026-12-25", "2026-12-31"), null);
	assert.equal(problem("2026-12-25", "2027-02-22"), null);
	assert.equal(problem("2026-12-25", "2027-02-23"), "too_long");
	assert.equal(problem("2027-04-01", "2027-04-20"), "too_far");
});

test("支払う前は取り下げ、支払った後は取りやめ。終わった募集には何もできない", () => {
	assert.deepEqual(campaignActions("awaiting_payment"), ["pay", "discard"]);
	assert.deepEqual(campaignActions("active"), ["pause", "cancel"]);
	assert.deepEqual(campaignActions("settled"), []);
});

test("案内文で、評価・文言・修正・ハッシュタグを条件にしたら気づく", () => {
	assert.deepEqual(demandsIn("★5 の投稿をお願いします"), ["rating"]);
	assert.deepEqual(demandsIn("#冬の鍋 を付けて、投稿前に確認させてください"), ["hashtag", "edit"]);
	assert.deepEqual(demandsIn("「美味しい」と書いてください。悪い感想は控えてください"), ["praise"]);
	assert.deepEqual(demandsIn("季節の鍋を始めました。率直な感想をお待ちしています"), []);
	assert.deepEqual(demandsIn(null), []);
});
