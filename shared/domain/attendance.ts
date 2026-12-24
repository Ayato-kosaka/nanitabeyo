/**
 * #2194 似た条件の予約が、過去に «来た・来なかった・取り消した» 割合。
 *
 * 【設計】店の過去の予約だけから数える（ほかの店の実績は混ぜない）。条件を全部そろえると件数が足りないことが多いので、
 * 足りるまで条件を 1 つずつ外し、«何をそろえて数えたか» を一緒に返す。件数が足りない間は割合を出さない。
 */
export const ATTENDANCE_LEADS = ["same_day", "within_3", "within_14", "over_14"] as const;
export const ATTENDANCE_PARTIES = ["one_or_two", "three_or_four", "five_or_more"] as const;
export const ATTENDANCE_ROUTES = ["phone", "web", "media", "ai"] as const;
export type AttendanceConditions = {
	/** 予約した日から来店までの日数 */
	lead: (typeof ATTENDANCE_LEADS)[number];
	party: (typeof ATTENDANCE_PARTIES)[number];
	route: (typeof ATTENDANCE_ROUTES)[number];
	/** カードの登録か前払いがある */
	isSecured: boolean;
};
export type AttendanceTally = { total: number; noShow: number; cancelled: number };
export type AttendanceRecord = AttendanceConditions & AttendanceTally;
export type AttendanceBasis = AttendanceTally & {
	/** そろえた条件。空なら店の全部の予約 */
	matched: readonly (keyof AttendanceConditions)[];
	/** 0〜1。件数が足りなければ null */
	noShowRate: number | null;
	cancelRate: number | null;
};

/** 割合を出してよい件数。少ないと、1 件の無断で大きく動く */
export const ATTENDANCE_MIN_TOTAL = 30;
/** 効き目の弱い条件から外す */
const STEPS: readonly (readonly (keyof AttendanceConditions)[])[] = [
	["isSecured", "lead", "party", "route"],
	["isSecured", "lead", "party"],
	["isSecured", "lead"],
	["isSecured"],
	[],
];

export function attendanceBasis(
	records: readonly AttendanceRecord[],
	wanted: AttendanceConditions,
	minTotal = ATTENDANCE_MIN_TOTAL,
): AttendanceBasis {
	let last: AttendanceBasis | null = null;
	for (const matched of STEPS) {
		const tally = { total: 0, noShow: 0, cancelled: 0 };
		for (const record of records) {
			if (!matched.every((key) => record[key] === wanted[key])) continue;
			tally.total += record.total;
			tally.noShow += record.noShow;
			tally.cancelled += record.cancelled;
		}
		const isEnough = tally.total >= minTotal;
		last = {
			...tally,
			matched,
			noShowRate: isEnough ? tally.noShow / tally.total : null,
			cancelRate: isEnough ? tally.cancelled / tally.total : null,
		};
		if (isEnough) return last;
	}
	return last!;
}
