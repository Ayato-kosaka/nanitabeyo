/**
 * #2197 クーポンで来店した組数に応じた、利用料の割引（還元）の判定と記帳（正本）。
 *
 * 【設計】
 * - 1 組あたりの額・同じ人を数えない日数・自動で保留する閾値は、料金の版（`discount_rules[].params`）が持つ。
 * - 還元の記録（`payments.credit_ledger`）は追記だけ。«あるべき状態» と記録を比べ、足りない行を作る。
 *   何度動かしても、途中で落ちても、同じ来店は 1 回しか還元されない。
 * - 確定した請求書は直さない。確定後の取り消しは、実際に引いた差額だけを次の請求に足す。
 */
import { reversalAmount } from "./billing";
import { addDays } from "./serviceDate";

/** 来店の翌月のこの日から確定する。それまでは、会計の取り消し・訂正を待つ */
export const VISIT_CONFIRM_DAY = 4;

/** 還元しない理由。店舗に見せる */
export const VISIT_EXCLUSIONS = ["not_member", "own_store", "repeat", "before_contract", "declined"] as const;
export type VisitExclusion = (typeof VISIT_EXCLUSIONS)[number];
/** 人が確かめるまで還元を保留する理由。運営に見せる */
export const VISIT_REVIEWS = ["new_accounts", "rapid"] as const;
export type VisitReview = (typeof VISIT_REVIEWS)[number];

export type VisitRules = {
	/** 同じ人の来店を、この日数の間は 1 回だけ数える。0 は毎回数える */
	repeatDays: number;
	review: {
		/** 作成から newAccountDays 日以内の会員が、組数の newAccountShareBp 以上（newAccountMin 組以上のとき） */
		newAccountDays: number;
		newAccountShareBp: number;
		newAccountMin: number;
		/** rapidMinutes 分以内に、rapidCount 組以上の会計が続いた */
		rapidMinutes: number;
		rapidCount: number;
	} | null;
};

/** クーポンを使った 1 組。使わなかった・取り消された組は isUsed が false */
export type CouponVisit = {
	useId: string;
	userId: string | null;
	serviceDate: string;
	isUsed: boolean;
	/** 会計の済んだ時刻 */
	settledMs: number | null;
	/** その店舗のメンバー */
	isOwnStore: boolean;
	/** 来店の日に、会員になってから何日たっていたか */
	accountAgeDays: number | null;
};
export type VisitVerdict =
	| { state: "credit" }
	| { state: "excluded"; reason: VisitExclusion }
	| { state: "review"; reason: VisitReview };

const DAY = 86_400_000;
const daysBetween = (a: string, b: string) =>
	Math.abs(Date.parse(`${a}T00:00:00Z`) - Date.parse(`${b}T00:00:00Z`)) / DAY;

/** 使われた組ごとに、還元する・しない・保留を決める。使われなかった組は結果に入らない */
export function judgeVisits(
	visits: readonly CouponVisit[],
	rules: VisitRules,
	startedOn: string,
): Map<string, VisitVerdict> {
	const verdicts = new Map<string, VisitVerdict>();
	const used = visits
		.filter((visit) => visit.isUsed)
		.sort((a, b) => (a.serviceDate + a.useId < b.serviceDate + b.useId ? -1 : 1));
	const lastByUser = new Map<string, string>();
	const candidates: CouponVisit[] = [];
	for (const visit of used) {
		const last = visit.userId === null ? undefined : lastByUser.get(visit.userId);
		const reason: VisitExclusion | null =
			visit.userId === null
				? "not_member"
				: visit.isOwnStore
					? "own_store"
					: visit.serviceDate < startedOn
						? "before_contract"
						: last !== undefined && daysBetween(last, visit.serviceDate) < rules.repeatDays
							? "repeat"
							: null;
		if (reason) {
			verdicts.set(visit.useId, { state: "excluded", reason });
			continue;
		}
		lastByUser.set(visit.userId!, visit.serviceDate);
		verdicts.set(visit.useId, { state: "credit" });
		candidates.push(visit);
	}
	if (!rules.review) return verdicts;

	const { newAccountDays, newAccountShareBp, newAccountMin, rapidMinutes, rapidCount } = rules.review;
	const byMonth = new Map<string, CouponVisit[]>();
	for (const visit of candidates) {
		const month = visit.serviceDate.slice(0, 7);
		byMonth.set(month, [...(byMonth.get(month) ?? []), visit]);
	}
	for (const month of byMonth.values()) {
		const fresh = month.filter((visit) => visit.accountAgeDays !== null && visit.accountAgeDays <= newAccountDays);
		if (fresh.length < newAccountMin || fresh.length * 10_000 < month.length * newAccountShareBp) continue;
		for (const visit of fresh) verdicts.set(visit.useId, { state: "review", reason: "new_accounts" });
	}
	const timed = candidates.filter((visit) => visit.settledMs !== null).sort((a, b) => a.settledMs! - b.settledMs!);
	for (let from = 0; from + rapidCount <= timed.length; from++) {
		const group = timed.slice(from, from + rapidCount);
		if (group.at(-1)!.settledMs! - group[0]!.settledMs! > rapidMinutes * 60_000) continue;
		for (const visit of group) verdicts.set(visit.useId, { state: "review", reason: "rapid" });
	}
	return verdicts;
}

/** `payments.credit_ledger` の来店の行。記録した順 */
export type VisitCreditRow = {
	useId: string;
	/** 差し引く（足し戻す）請求の月の 1 日 */
	period: string;
	kind: "visit_credit" | "reversal";
	amountMinor: number;
};

/** 次の月の 1 日 */
export const nextMonthOf = (date: string): string => `${addDays(`${date.slice(0, 7)}-01`, 31).slice(0, 7)}-01`;
/** その来店を確定できる最初の日 */
export const confirmDateOf = (serviceDate: string): string => addDays(nextMonthOf(serviceDate), VISIT_CONFIRM_DAY - 1);
/** その来店の還元が入る請求の月。来店の翌月。もう確定していれば、まだ確定していない月 */
export const creditPeriodOf = (serviceDate: string, openPeriod: string): string =>
	[nextMonthOf(serviceDate), openPeriod].sort().at(-1)!;

/**
 * 足すべき行。
 * - 使われた組で、還元すると決まり、確定の日を過ぎたもの → visit_credit
 * - 還元したあとで、使われなかったことになったもの → reversal
 * 一度還元した組は、あとから判定（同じ人・保留）が変わっても取り消さない。来店そのものの取り消しだけを追う。
 */
export function planVisitCredits(input: {
	today: string;
	/** 最後に確定した請求の次の月。まだ 1 枚も確定していなければ、契約の最初の月 */
	openPeriod: string;
	/** 1 組あたりの額 */
	amountMinor: number;
	visits: readonly CouponVisit[];
	verdicts: ReadonlyMap<string, VisitVerdict>;
	rows: readonly VisitCreditRow[];
	/** 確定した請求の月 → 実際に差し引いた額 */
	usedByPeriod: ReadonlyMap<string, number>;
}): VisitCreditRow[] {
	const { today, openPeriod, amountMinor, visits, verdicts, usedByPeriod } = input;
	const added: VisitCreditRow[] = [];
	const all = () => [...input.rows, ...added];
	for (const visit of visits) {
		const { useId } = visit;
		const own = input.rows.filter((row) => row.useId === useId);
		const last = own.at(-1);
		const isCredited = last?.kind === "visit_credit";
		if (visit.isUsed && !isCredited) {
			const isDue = today >= confirmDateOf(visit.serviceDate) && verdicts.get(useId)?.state === "credit";
			// 取り消しが取り消された組は、戻した額と同じだけを再び差し引く
			const amount = last ? 0 - last.amountMinor : isDue ? amountMinor : null;
			if (amount !== null) {
				const period = creditPeriodOf(visit.serviceDate, openPeriod);
				added.push({ useId, period, kind: "visit_credit", amountMinor: amount });
			}
		} else if (!visit.isUsed && isCredited) {
			const usedMinor = usedByPeriod.get(last.period);
			const amount = usedMinor === undefined ? last.amountMinor : finalizedReversal(all(), last, usedMinor);
			added.push({
				useId,
				// 請求がまだ確定していない月なら、その月の中で打ち消す
				period: usedMinor === undefined ? last.period : openPeriod,
				kind: "reversal",
				amountMinor: 0 - amount,
			});
		}
	}
	return added;
}

/** 確定した月から 1 組が取り消されたときに、足し戻す額 */
function finalizedReversal(rows: readonly VisitCreditRow[], target: VisitCreditRow, usedMinor: number): number {
	const inPeriod = rows.filter((row) => row.period === target.period);
	const earnedMinor = inPeriod.reduce((sum, row) => sum + row.amountMinor, 0);
	// 確定のあとで先に取り消された組の分は、もう残っていない（同じ月の中の打ち消しは、上の和に入っている）
	const goneMinor = inPeriod
		.filter((row) => row !== target && row.kind === "visit_credit")
		.filter((row) => {
			const next = rows.slice(rows.indexOf(row) + 1).find((later) => later.useId === row.useId);
			return next !== undefined && next.period !== row.period;
		})
		.reduce((sum, row) => sum + row.amountMinor, 0);
	// 引ききれなかった月は、実際に引いた額が上限。引ききれた月は、還元の額そのものが上限になる
	const capMinor = Math.min(usedMinor, earnedMinor);
	return reversalAmount({ earnedMinor: earnedMinor - goneMinor, capMinor }, target.amountMinor);
}
