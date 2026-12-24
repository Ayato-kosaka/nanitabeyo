import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { buildTerms, quoteFee, type CancellationPolicy, type VisitTime } from "../cancellationFee";
import {
	ANY_BOOKING,
	cautionsOf,
	checkRule,
	choosePolicy,
	conditionsFromJson,
	conditionsToJson,
	formatMoney,
	matchesConditions,
	POLICY_DEFAULTS,
	policyText,
	policyTextLines,
	type PolicyConditions,
} from "../paymentPolicy";

const course: CancellationPolicy = {
	kind: "card_guarantee",
	amountMinor: null,
	amountPer: "person",
	averageSpendMinor: null,
	basisNote: "食材と人員の費用",
	...POLICY_DEFAULTS.course,
};
const seat: CancellationPolicy = { ...course, averageSpendMinor: 4_000, ...POLICY_DEFAULTS.seat };
// 2026-12-31（木）19:00。5 時で日が変わる店
const visit: VisitTime = {
	startMs: Date.parse("2026-12-31T19:00:00+09:00"),
	serviceDate: "2026-12-31",
	timeZone: "Asia/Tokyo",
	dayEndHour: 29,
};
const booking = (extra: Partial<PolicyConditions>, target: Partial<Parameters<typeof matchesConditions>[1]> = {}) =>
	matchesConditions(
		{ ...ANY_BOOKING, ...extra },
		{ serviceDate: "2026-12-31", partySize: 4, courseIds: ["c1"], ...target },
	);

describe("どの決まりが当たるか", () => {
	it("コース・席だけ・人数・曜日で分かれる", () => {
		assert.equal(booking({}), true);
		assert.equal(booking({ target: "course" }), true);
		assert.equal(booking({ target: "seat" }), false);
		assert.equal(booking({ target: "seat" }, { courseIds: [] }), true);
		assert.equal(booking({ target: "course", courseIds: ["c2"] }), false);
		assert.equal(booking({ target: "course", courseIds: ["c2"] }, { courseIds: ["c1", "c2"] }), true);
		assert.equal(booking({ minParty: 5 }), false);
		assert.equal(booking({ minParty: 4, maxParty: 4 }), true);
		assert.equal(booking({ maxParty: 3 }), false);
		assert.equal(booking({ daysOfWeek: [4] }), true);
		assert.equal(booking({ daysOfWeek: [5, 6] }), false);
	});
	it("上から順に見て、最初に当たった 1 つだけを使う", () => {
		const rules = [
			{ name: "全部", priority: 2, conditions: ANY_BOOKING },
			{ name: "8名から", priority: 0, conditions: { ...ANY_BOOKING, minParty: 8 } },
			{ name: "コース", priority: 1, conditions: { ...ANY_BOOKING, target: "course" as const } },
		];
		const pick = (partySize: number, courseIds: string[]) =>
			choosePolicy(rules, { serviceDate: "2026-12-31", partySize, courseIds })?.name;
		assert.equal(pick(8, ["c"]), "8名から");
		assert.equal(pick(2, ["c"]), "コース");
		assert.equal(pick(2, []), "全部");
		assert.equal(choosePolicy([rules[1]!], { serviceDate: "2026-12-31", partySize: 2, courseIds: [] }), null);
	});
	it("保存して読み直しても同じ。読めない条件は null（全部の予約に当てない）", () => {
		const conditions: PolicyConditions = {
			target: "course",
			courseIds: ["c1"],
			minParty: 2,
			maxParty: null,
			daysOfWeek: [0, 6],
		};
		assert.deepEqual(conditionsFromJson(JSON.parse(JSON.stringify(conditionsToJson(conditions)))), conditions);
		assert.deepEqual(conditionsFromJson({}), ANY_BOOKING);
		for (const broken of [null, [], "x", { target: "other" }, { min_party: "4" }, { course_ids: [1] }]) {
			assert.equal(conditionsFromJson(broken), null);
		}
	});
});

describe("公開の前の検査", () => {
	const at = (target: PolicyConditions["target"]) => ({ ...ANY_BOOKING, target });
	it("席だけの決まりは、平均の客単価か決まった額が要る", () => {
		assert.deepEqual(checkRule(course, at("course")), []);
		assert.deepEqual(checkRule(course, at("seat")), ["average_required"]);
		assert.deepEqual(checkRule(course, at("any")), ["average_required"]);
		assert.deepEqual(checkRule(seat, at("seat")), []);
		assert.deepEqual(checkRule({ ...course, amountMinor: 3_000 }, at("seat")), []);
	});
	it("根拠・人数の範囲・前払いの額", () => {
		assert.deepEqual(checkRule({ ...seat, basisNote: " " }, at("seat")), ["basis_required"]);
		assert.deepEqual(checkRule(course, { ...at("course"), minParty: 5, maxParty: 4 }), ["party_range"]);
		assert.deepEqual(checkRule({ ...course, kind: "prepay" }, at("any")), ["course_or_amount_required"]);
	});
	it("もめやすい決まりには注意を出すが、止めない", () => {
		const full = { ...course, tiers: [{ unit: "day" as const, before: 0, rateBp: 10_000 }] };
		assert.deepEqual(checkRule(full, at("course")), []);
		assert.deepEqual(cautionsOf(full, at("course")), ["contacted_full_rate"]);
		assert.deepEqual(cautionsOf({ ...seat, noShowRateBp: 9_000 }, at("seat")), ["seat_rate_high"]);
		assert.deepEqual(cautionsOf(seat, at("seat")), []);
	});
});

describe("客に見せる文", () => {
	const base = { storeName: "見本酒場", currency: "JPY", locale: "ja" };
	it("はじめの値: コースは 2 日前まで無料・前日 30%・当日 50%・連絡なし 100%", () => {
		assert.deepEqual(policyText({ ...base, policy: course }, "course").fees, [
			{ when: "2日前まで", fee: "無料" },
			{ when: "前日", fee: "コース料金の30%" },
			{ when: "当日（ご連絡あり）", fee: "コース料金の50%" },
			{ when: "ご連絡なくお越しにならない場合", fee: "コース料金の100%" },
		]);
	});
	it("はじめの値: 席だけは、連絡があれば無料", () => {
		assert.deepEqual(policyText({ ...base, policy: seat }, "average").fees, [
			{ when: "ご連絡のあるキャンセル", fee: "無料" },
			{ when: "ご連絡なくお越しにならない場合", fee: "平均のご利用額（お一人）の50%" },
		]);
	});
	it("予約が決まっていれば日付と金額を出し、その額は請求の計算と同じ", () => {
		const terms = buildTerms(course, { partySize: 3, courseTotalMinor: 9_999, currency: "JPY" })!;
		const text = policyText({ ...base, policy: course, booking: { terms, visit } }, "course");
		assert.deepEqual(text.fees, [
			{ when: "12月29日（2日前）まで", fee: "無料" },
			{ when: "12月30日 前日", fee: "2,999円（コース料金の30%）" },
			{ when: "12月31日 当日（ご連絡あり）", fee: "4,999円（コース料金の50%）" },
			{ when: "ご連絡なくお越しにならない場合", fee: "9,999円（コース料金の100%）" },
		]);
		const fee = quoteFee({
			terms,
			visit,
			atMs: Date.parse("2026-12-30T12:00:00+09:00"),
			cause: { kind: "cancelled", by: "guest" },
		});
		assert.equal(fee.feeMinor, 2_999);
		assert.match(text.summary, /最大 9,999円/);
		assert.match(text.consent!, /見本酒場.*最大 9,999円.*30日以内に 1 回/);
	});
	it("時刻で区切る決まりは、店の時刻で «◯日 ◯時» と出す", () => {
		const policy: CancellationPolicy = {
			...course,
			tiers: [
				{ unit: "day", before: 1, rateBp: 3_000, minute: 1080 },
				{ unit: "hour", before: 3, rateBp: 8_000 },
			],
		};
		const terms = buildTerms(policy, { partySize: 2, courseTotalMinor: 10_000, currency: "JPY" })!;
		assert.deepEqual(
			policyText({ ...base, policy, booking: { terms, visit } }, "course").fees.map((row) => row.when),
			["12月30日 18:00まで", "12月30日 18:00から", "12月31日 16:00から", "ご連絡なくお越しにならない場合"],
		);
		assert.deepEqual(
			policyText({ ...base, policy }, "course").fees.map((row) => row.when),
			["前日の18:00まで", "前日の18:00から", "ご来店の3時間前から", "ご連絡なくお越しにならない場合"],
		);
	});
	it("すべての予約に使う規則でも、実際に率を掛けた元の名前で出す", () => {
		// 平均の客単価も決めてある規則。コースのある予約はコースの代金から計算する
		const any: CancellationPolicy = { ...course, averageSpendMinor: 4_000 };
		const noShow = (partySize: number, courseTotalMinor: number | null) => {
			const terms = buildTerms(any, { partySize, courseTotalMinor, currency: "JPY" })!;
			return policyText({ ...base, policy: any, booking: { terms, visit } }, "average").fees.at(-1)!.fee;
		};
		assert.equal(noShow(2, 12_000), "12,000円（コース料金の100%）");
		assert.equal(noShow(2, null), "8,000円（平均のご利用額（人数分）の100%）");
		assert.equal(noShow(1, null), "4,000円（平均のご利用額（お一人）の100%）");
	});
	it("前払いは «いま払う額» を言い、英語でも出る", () => {
		const policy: CancellationPolicy = { ...course, kind: "prepay" };
		const terms = buildTerms(policy, { partySize: 2, courseTotalMinor: 12_000, currency: "JPY" })!;
		const text = policyText({ ...base, locale: "en-US", policy, booking: { terms, visit } }, "course");
		assert.equal(text.summary, "You pay ¥12,000 when you book.");
		assert.deepEqual(text.fees[0], { when: "Until Dec 29", fee: "Free" });
		assert.equal(text.fees[1]!.fee, "¥3,600 (30% of the course price)");
		assert.equal(policyTextLines(text)[1], "Until Dec 29: Free");
	});
	it("カードのいらない決まりは、料金の行も同意も出さない", () => {
		const text = policyText({ ...base, policy: { ...course, kind: "none" } }, "course");
		assert.deepEqual([text.fees, text.consent], [[], null]);
	});
	it("金額の書き方", () => {
		assert.equal(formatMoney(1_234_567, "JPY", "ja"), "1,234,567円");
		assert.equal(formatMoney(50, "JPY", "en"), "¥50");
		assert.equal(formatMoney(1_250, "USD", "en"), "$12.50");
	});
});
