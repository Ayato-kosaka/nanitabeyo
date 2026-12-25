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
import { IS_STORE_AD_TERMS_PUBLISHED, STORE_AD_TERMS } from "../storeTerms";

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

test("1 人の上限を超えた分は、ほかの投稿者へ成果に応じて配分し直し、残額が無ければ返金しない", () => {
	const opens = (count: number, creatorUserId: string) =>
		Array.from({ length: count }, () => outcome({ postId: `post-${creatorUserId}`, creatorUserId }));
	const amounts = (outcomes: Outcome[], extra: Partial<RewardRule>, budgetMinor = 1000) => {
		const { posts, distributedMinor, refundMinor } = run(outcomes, extra, budgetMinor);
		return { shares: posts.map(({ amountMinor }) => amountMinor), distributedMinor, refundMinor };
	};
	// 広告原資 1,000 円・分配の総額 700 円・1 人の上限 350 円。点は 9:1:1
	const three = [...opens(9, "c1"), ...opens(1, "c2"), ...opens(1, "c3")];
	assert.deepEqual(amounts(three, { capPerCreatorBp: 5000 }), {
		shares: [350, 175, 175],
		distributedMinor: 700,
		refundMinor: 0,
	});
	// 配分し直した結果、2 人目も上限に達する場合は、さらに残りの投稿者へ配分する（上限 280 円）
	assert.deepEqual(amounts([...opens(20, "c1"), ...opens(8, "c2"), ...opens(1, "c3")], { capPerCreatorBp: 4000 }), {
		shares: [280, 280, 140],
		distributedMinor: 700,
		refundMinor: 0,
	});
	// 配分する相手が残らないときの残額だけを、店舗へ返す
	assert.deepEqual(amounts(opens(5, "c1"), { capPerCreatorBp: 5000 }), {
		shares: [350],
		distributedMinor: 350,
		refundMinor: 350,
	});
});

test("上限は投稿ではなく人に掛かる。成果 1 件の上限を超えた分も、配分し直す", () => {
	const visits = [
		outcome({ kind: "visit" }),
		outcome({ kind: "visit", postId: "p2" }),
		outcome({ kind: "visit", postId: "p3", creatorUserId: "c3" }),
	];
	const perCreator = run(visits, { capPerCreatorBp: 5000 });
	assert.deepEqual(
		perCreator.posts.map(({ amountMinor }) => amountMinor),
		[1750, 1750, 3500],
	);
	const perOutcome = run(visits, { capPerOutcomeMinor: 1000 });
	assert.deepEqual([perOutcome.distributedMinor, perOutcome.refundMinor], [3000, 4000]);
	// 来店の投稿は 1 件で 3,000 円まで。地図だけの投稿は 2 件で 6,000 円まで受け取れる
	const uneven = run(
		[outcome({ kind: "visit" }), ...[1, 2].map(() => outcome({ postId: "p2", creatorUserId: "c2" }))],
		{ capPerOutcomeMinor: 3000 },
	);
	assert.deepEqual(
		uneven.posts.map(({ amountMinor }) => amountMinor),
		[3000, 4000],
	);
});

test("どの成果と上限でも、分配と返金の合計は枠と一致し、1 人の上限を超えない。残額が出るのは、全員が上限に達したときだけ", () => {
	let seed = 11;
	const random = (max: number) => (seed = (seed * 48_271) % 2_147_483_647) % max;
	for (let round = 0; round < 300; round += 1) {
		const capPerCreatorBp = 500 + random(9501);
		const outcomes = Array.from({ length: 1 + random(30) }, () => {
			const creatorUserId = `c${random(5)}`;
			return outcome({
				creatorUserId,
				postId: `${creatorUserId}-${random(3)}`,
				kind: random(4) ? "map_open" : "visit",
			});
		});
		const { posts, poolMinor, distributedMinor, refundMinor } = run(
			outcomes,
			{ capPerCreatorBp },
			100 + random(100_000),
		);
		const cap = Math.floor((poolMinor * capPerCreatorBp) / 10_000);
		const perCreator = new Map<string, number>();
		for (const { creatorUserId, amountMinor } of posts) {
			perCreator.set(creatorUserId, (perCreator.get(creatorUserId) ?? 0) + amountMinor);
		}
		const totals = [...perCreator.values()];
		assert.ok(totals.every((total) => total <= cap));
		if (distributedMinor === 0) continue;
		assert.equal(distributedMinor + refundMinor, poolMinor);
		if (refundMinor > 0) assert.ok(totals.every((total) => total === cap));
	}
});

test("運営が 1 回目を除いても、同じ人の同じ日の 2 回目と、集中した分は有効にならない", () => {
	const first = outcome({ actorKey: "g", invalidReason: "operator" });
	assert.deepEqual(reasons([first, outcome({ actorKey: "g" })]), ["operator", "repeat"]);
	// 取り消した予約は成果ではないので、同じ日に取り直した予約は数える
	assert.deepEqual(
		reasons([
			outcome({ actorKey: "g", kind: "reservation", invalidReason: "cancelled" }),
			outcome({ actorKey: "g", kind: "reservation" }),
		]),
		["cancelled", null],
	);
	const burst = Array.from({ length: 11 }, (_, index) =>
		outcome({ atMs: DAY + index * 1000, invalidReason: index === 0 ? "operator" : null }),
	);
	assert.deepEqual(
		reasons(burst).filter((reason) => reason !== null),
		["operator", "burst"],
	);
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

test("店舗向けの利用条件の案文: 法務の確認が済むまで表示しない。再配分・返金・中止の扱いを含み、率と金額を固定しない", () => {
	assert.equal(IS_STORE_AD_TERMS_PUBLISHED, false);
	const text = STORE_AD_TERMS.join("\n");
	for (const word of ["再配分", "返金", "中止", "「PR」", "禁止"]) assert.ok(text.includes(word), word);
	assert.doesNotMatch(text, /\d+(?:\.\d+)?\s?[%円]/);
});
