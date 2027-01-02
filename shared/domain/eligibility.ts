/**
 * #2197 利用料の割引の条件の判定（正本）。
 *
 * 【設計】
 * - 必要な件数・日数・割合は料金の条件なので、コードに書かず料金の版（`discount_rules[].params.checks`）から読む。
 * - 判定は毎日 1 回、機械が行う。人の裁量を入れない。結果は «何が・いくつ足りないか» と一緒に残し、
 *   店舗の画面から足りない項目の設定画面へ進めるようにする。
 */

export const ELIGIBILITY_CHECKS = [
	/** 店舗の確認が済んでいる */
	"verified",
	/** 今後 need 日の営業時間（定休日を含む）が決まっている */
	"hours_days",
	/** 公開中で価格のある料理が need 品以上。公開中の料理が need 品に満たない店舗は、全品に価格がある */
	"menu_items",
	/** 公開中の料理に付けた写真が need 枚以上。動画と、店舗の外観・内観の写真は数えない */
	"photos",
	/** 掲載情報の確認から need 日以内 */
	"fresh_days",
	/** 直近 windowDays 日の営業日のうち、need（1/10000）以上の日に POS のデータを受信した */
	"pos_days",
] as const;
export type EligibilityCheckKey = (typeof ELIGIBILITY_CHECKS)[number];
export type EligibilityCheck = { check: EligibilityCheckKey; need: number; windowDays: number | null };

const MAX_WINDOW_DAYS = 92;

/** 料金の版の 1 件を読む。形が合わなければ null */
export function checkFromRow(value: unknown): EligibilityCheck | null {
	const row = (value ?? {}) as Record<string, unknown>;
	const isCount = (entry: unknown, max: number): entry is number =>
		typeof entry === "number" && Number.isSafeInteger(entry) && entry >= 1 && entry <= max;
	switch (row.check) {
		case "verified":
			return { check: "verified", need: 1, windowDays: null };
		case "hours_days":
			return isCount(row.min, 31) ? { check: "hours_days", need: row.min, windowDays: null } : null;
		case "menu_items":
		case "photos":
			return isCount(row.min, 1000) ? { check: row.check, need: row.min, windowDays: null } : null;
		case "fresh_days":
			return isCount(row.max, 366) ? { check: "fresh_days", need: row.max, windowDays: null } : null;
		case "pos_days":
			return isCount(row.min_bp, 10_000) && isCount(row.window_days, MAX_WINDOW_DAYS)
				? { check: "pos_days", need: row.min_bp, windowDays: row.window_days }
				: null;
		default:
			return null;
	}
}

export type StoreFacts = {
	isVerified: boolean;
	/** 今日から数えて、営業時間が決まっている連続の日数 */
	hoursDays: number;
	/** 公開中の料理 */
	menuItems: number;
	pricedMenuItems: number;
	/** 公開中の料理に付けた写真。動画は含めない */
	photos: number;
	/** 掲載情報を最後に確認してからの日数。一度も確認していなければ null */
	freshDays: number | null;
	/** POS とつながってから昨日までの営業日。古い順。つながっていなければ null */
	posDays: readonly { isMet: boolean; isExcused: boolean }[] | null;
};
export type CheckResult = {
	check: EligibilityCheckKey;
	isMet: boolean;
	/** いまの数。数える対象が無ければ null */
	current: number | null;
	/** 満たすのに必要な数。current と同じ単位 */
	need: number;
};

export function judgeCheck(rule: EligibilityCheck, facts: StoreFacts): CheckResult {
	const { check, need } = rule;
	const atLeast = (current: number, target = need): CheckResult => ({
		check,
		isMet: current >= target,
		current,
		need: target,
	});
	switch (check) {
		case "verified":
			return atLeast(facts.isVerified ? 1 : 0);
		case "hours_days":
			return atLeast(facts.hoursDays);
		case "menu_items":
			// 料理の少ない店舗が、条件を満たせない状態になることを避ける
			return atLeast(facts.pricedMenuItems, facts.menuItems === 0 ? need : Math.min(need, facts.menuItems));
		case "photos":
			return atLeast(facts.photos);
		case "fresh_days":
			return { check, isMet: facts.freshDays !== null && facts.freshDays <= need, current: facts.freshDays, need };
		case "pos_days": {
			if (facts.posDays === null) return { check, isMet: false, current: null, need: 1 };
			const counted = facts.posDays.slice(-rule.windowDays!).filter((day) => day.isMet || !day.isExcused);
			const target = Math.max(1, Math.ceil((counted.length * need) / 10_000));
			return atLeast(counted.filter((day) => day.isMet).length, target);
		}
	}
}

/** 1 つの割引の、今日の判定 */
export function judgeRule(
	checks: readonly EligibilityCheck[],
	facts: StoreFacts,
): { isMet: boolean; checks: CheckResult[] } {
	const results = checks.map((check) => judgeCheck(check, facts));
	return { isMet: results.length > 0 && results.every((result) => result.isMet), checks: results };
}
