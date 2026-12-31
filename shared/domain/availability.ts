/**
 * #2194 «何時なら入るか» の判定（正本）。
 *
 * 【設計】
 * - 客の予約ページ・電話・AI・提携サイトへ渡す空き・店の画面が、すべてこの関数の答えを使う。
 * - 断ったときは理由を返す。画面の文言・別の時刻の案内・«断った予約» の記録に使うため、
 *   «無し» だけを返さない。
 * - 店の人は警告つきで規則を超えられる（`channel: "staff"`）。卓が無いことだけは超えられない。
 * - 一覧（findSlots）と 1 つの時刻の判定（judgeStart）は同じ中身を通る。分けて書くと、
 *   «一覧では空いていたのに入れられない» が必ず起きる。
 */
import { SeatingPlan, type SeatingLimits, type SeatingMove, type SeatingRequest } from "./seating";
import { addDays, dayOfWeek, toInstant } from "./serviceDate";

export type BookingChannel = "web" | "ai" | "media" | "staff";

export type ServicePeriod = {
	id: string;
	name: string;
	/** 0 = 日曜 … 6 = 土曜 */
	daysOfWeek: readonly number[];
	/** 0:00 からの分。翌日にまたぐ営業は 1440 を超える */
	startMinute: number;
	endMinute: number;
	lastEntryMinute: number;
	isWebOpen: boolean;
	/** 入店できる時刻を決める（一斉スタート・2 部制）。空なら枠の刻みごと */
	startMinutes?: readonly number[];
};

export type CalendarOverride = {
	kind: "closed" | "web_stop" | "special_hours";
	startMinute: number | null;
	endMinute: number | null;
	/** web_stop だけ。この席の種類だけネットの受付を止める（個室だけ電話で受ける日など） */
	seatTypeId?: string | null;
};

export type DurationRule = {
	minParty: number;
	maxParty: number;
	servicePeriodId: string | null;
	durationMinutes: number;
	/** 満席のときに «◯時間制なら入ります» と案内してよい長さ */
	shortMinutes?: number | null;
};

export type HolidayRule = "as_weekday" | "as_sunday" | "closed";

export type AvailabilityCourse = {
	minParty: number;
	maxParty: number;
	durationMinutes: number | null;
	leadMinutes: number;
	availableFrom: string | null;
	availableUntil: string | null;
	servicePeriodIds: readonly string[];
	seatTypeIds: readonly string[];
	/** «cutoffDays 日前の cutoffMinute まで»。cutoffMinute が無ければその日いっぱい */
	cutoffDays?: number | null;
	cutoffMinute?: number | null;
	/** 1 日に出せる数 */
	dailyLimit?: number | null;
	/** 空なら毎日 */
	daysOfWeek?: readonly number[];
};

export type AvailabilityRules = {
	timeZone: string;
	slotMinutes: number;
	defaultDurationMinutes: number;
	/** 片付けの時間。次の組はこの分だけ後から入れる */
	turnoverMinutes: number;
	webEnabled: boolean;
	webPausedUntilMs: number | null;
	webMinParty: number;
	webMaxParty: number;
	webLeadMinutes: number;
	webMaxDaysAhead: number;
	arrivalMaxGroups: number | null;
	arrivalMaxCovers: number | null;
	/** 同時に店内にいる人数の上限 */
	concurrentMaxCovers?: number | null;
	/** 来店の N 日前までは、卓の «早いうちの最低人数» を守る。N 日を切ったら少人数にも売る */
	earlyMinPartyDays?: number | null;
	holidayRule?: HolidayRule;
	/** 店のために取り置く卓の数。店の端末がすべて切れている間だけ API が 1 以上を入れる */
	keepFreeTables?: number;
	periods: readonly ServicePeriod[];
	durationRules: readonly DurationRule[];
};

export type AvailabilityQuery = {
	serviceDate: string;
	partySize: number;
	seatTypeId: string | null;
	channel: BookingChannel;
	nowMs: number;
	/** 今日の営業日（店の時間で） */
	today: string;
	course?: AvailabilityCourse | null;
	/** コースの数。省くと人数ぶん */
	courseQuantity?: number;
	/** 貸切。同じ時間にほかの予約があると入らない */
	isPrivateHire?: boolean;
	/** 店の人が滞在の長さを決めたとき */
	durationMinutes?: number | null;
	allowedTableIds?: ReadonlySet<string>;
	/** 卓は店の人が選ぶ。空きと貸切は見ず、時刻・コース・上限の規則だけを見る */
	isTableChosen?: boolean;
	/** もう受けた予約の、時刻を変えない変更。営業時間と受付の締切は見直さない */
	keepsStart?: boolean;
};

type Range = { startMs: number; endMs: number };

export type AvailabilityDay = {
	overrides: readonly CalendarOverride[];
	/** その日に来る組。同じ開始時刻の上限を数える */
	arrivals: readonly { startMs: number; partySize: number }[];
	plan: SeatingPlan;
	/** 祝日か（`holidays.ts`） */
	isHoliday?: boolean;
	/** 店内にいる組（卓が未定のものも含む）。concurrentMaxCovers と貸切の判定に要る */
	occupancy?: readonly (Range & { partySize: number })[];
	/** 貸切の時間 */
	privateHires?: readonly Range[];
	/** そのコースがその日にもう出ている数。dailyLimit の判定に要る */
	courseSoldCount?: number;
	/** 空席が無いときに、スタッフの確認を条件とする席の移動の案を探す（#2302）。省くと案を出さない */
	proposeMoves?: (request: SeatingRequest) => MoveProposal | null;
};

export type RejectReason =
	| "web_closed"
	| "party_out_of_range"
	| "too_far"
	| "closed_day"
	| "outside_hours"
	| "course_unavailable"
	| "course_cutoff"
	| "course_sold_out"
	| "too_late"
	| "arrival_limit"
	| "concurrent_limit"
	| "early_min_party"
	| "private_hire"
	| "private_hire_conflict"
	| "kept_for_store"
	| "no_table_for_party"
	| "full";

/** 短い滞在なら入るとき */
export type ShortStay = {
	durationMinutes: number;
	endMs: number;
	tableIds: readonly string[];
	moves: readonly SeatingMove[];
};

/** 配席の確定後に、スタッフが確認すれば移せる予約（#2302） */
export type ProposedMove = {
	reservationId: string;
	/** 移す予約の時刻と人数。画面の表示と、確認した後に予約が変わっていないかの照合に使う */
	startMs: number;
	partySize: number;
	from: readonly string[];
	to: readonly string[];
};
/** この移動を確認すれば受けられる、という案。判定の時点では、どの予約も移していない */
export type MoveProposal = {
	/** 受ける予約の卓 */
	tableIds: readonly string[];
	moves: readonly ProposedMove[];
};

export type StartJudgement = {
	minute: number;
	startMs: number;
	/** 客に伝える退店の時刻（片付けの時間は含まない） */
	endMs: number;
	/** 営業の枠の外で店の人が受けるときは null */
	servicePeriodId: string | null;
	isAvailable: boolean;
	reason: RejectReason | null;
	/** 店の人が警告つきで超えられる理由か */
	canOverride: boolean;
	tableIds: readonly string[];
	moves: readonly SeatingMove[];
	shortStay: ShortStay | null;
	/** 満席（reason が full）でも、席の移動を確認すれば受けられるとき。画面は「席の移動が必要」と表示する */
	moveProposal: MoveProposal | null;
	/** 誰も動かさずに使える卓の数。«残りわずか» の表示用 */
	remainingTables: number;
};

export type Slot = StartJudgement & { servicePeriodId: string };

export type AvailabilityResult = { slots: readonly Slot[]; dayReason: RejectReason | null };

function matchDurationRule(
	rules: Pick<AvailabilityRules, "durationRules">,
	partySize: number,
	servicePeriodId: string | null,
): DurationRule | undefined {
	const matching = rules.durationRules.filter(
		(rule) =>
			rule.minParty <= partySize &&
			partySize <= rule.maxParty &&
			(rule.servicePeriodId === null || rule.servicePeriodId === servicePeriodId),
	);
	// 時間帯を指定した規則を、指定しない規則より優先する
	return matching.find((rule) => rule.servicePeriodId !== null) ?? matching[0];
}

export function resolveDurationMinutes(
	rules: Pick<AvailabilityRules, "durationRules" | "defaultDurationMinutes">,
	partySize: number,
	servicePeriodId: string | null,
	course?: Pick<AvailabilityCourse, "durationMinutes"> | null,
): number {
	if (course?.durationMinutes) return course.durationMinutes;
	return matchDurationRule(rules, partySize, servicePeriodId)?.durationMinutes ?? rules.defaultDurationMinutes;
}

/** 規則の上での曜日。祝日を日曜として扱う店では 0 になる */
export function effectiveWeekday(serviceDate: string, isHoliday = false, rule: HolidayRule = "as_weekday"): number {
	return isHoliday && rule === "as_sunday" ? 0 : dayOfWeek(serviceDate);
}

/**
 * その日に受ける営業の枠。臨時休業なら空。特別営業の終わりは客にも見せる «閉店» なので、
 * ふだんの «最後の入店から閉店まで» と同じ長さを空けて受け付ける。
 * 店がその日のために入れた特別営業は、«祝日は休み» より強い
 */
export function periodsFor(
	periods: readonly ServicePeriod[],
	serviceDate: string,
	overrides: readonly CalendarOverride[],
	holiday: { isHoliday?: boolean; rule?: HolidayRule } = {},
): ServicePeriod[] {
	if (overrides.some((o) => o.kind === "closed" && o.startMinute === null)) return [];
	const weekday = effectiveWeekday(serviceDate, holiday.isHoliday, holiday.rule);
	const regular = periods.filter((period) => period.daysOfWeek.includes(weekday));
	const special = overrides.filter((o) => o.kind === "special_hours" && o.startMinute !== null && o.endMinute !== null);
	if (special.length === 0) return holiday.isHoliday && holiday.rule === "closed" ? [] : regular;
	const candidates = regular.length > 0 ? regular : periods;
	return special.flatMap((o) => {
		const [startMinute, endMinute] = [o.startMinute!, o.endMinute!];
		// 昼と夜の 2 枠の日に、昼の特別営業へ夜の条件を当てない
		const [base] = [...candidates].sort(
			(a, b) => Math.abs(a.startMinute - startMinute) - Math.abs(b.startMinute - startMinute),
		);
		if (!base) return [];
		const lastEntryMinute = Math.max(startMinute, endMinute - (base.endMinute - base.lastEntryMinute));
		const startMinutes = (base.startMinutes ?? []).filter((m) => startMinute <= m && m <= lastEntryMinute);
		return [{ ...base, startMinute, endMinute, lastEntryMinute, startMinutes }];
	});
}

/** その枠で入店できる時刻 */
export function startMinutesOf(period: ServicePeriod, slotMinutes: number): number[] {
	if (period.startMinutes && period.startMinutes.length > 0) {
		return [...new Set(period.startMinutes)]
			.filter((minute) => period.startMinute <= minute && minute <= period.lastEntryMinute)
			.sort((a, b) => a - b);
	}
	const minutes: number[] = [];
	for (let minute = period.startMinute; minute <= period.lastEntryMinute; minute += slotMinutes) minutes.push(minute);
	return minutes;
}

const inWindow = (o: CalendarOverride, minute: number) =>
	(o.startMinute === null || o.startMinute <= minute) && (o.endMinute === null || minute < o.endMinute);
/** 店全体のネットの受付を止めている時間か */
const isWebStopped = (day: AvailabilityDay, minute: number) =>
	day.overrides.some((o) => o.kind === "web_stop" && !o.seatTypeId && inWindow(o, minute));
const overlaps = (a: Range, b: Range) => a.startMs < b.endMs && b.startMs < a.endMs;

/** ある時間の中で、同時に店内にいる人数の最大 */
export function peakCovers(occupancy: readonly (Range & { partySize: number })[], within: Range): number {
	const inside = occupancy.filter((o) => overlaps(o, within));
	const points = [within.startMs, ...inside.map((o) => o.startMs).filter((ms) => ms > within.startMs)];
	let peak = 0;
	for (const at of points) {
		let covers = 0;
		for (const o of inside) if (o.startMs <= at && at < o.endMs) covers += o.partySize;
		if (covers > peak) peak = covers;
	}
	return peak;
}

const holidayOf = (rules: AvailabilityRules, day: AvailabilityDay) => ({
	isHoliday: day.isHoliday,
	rule: rules.holidayRule,
});

export const courseCoversPeriod = (course: AvailabilityCourse | null, periodId: string | null) =>
	!course || course.servicePeriodIds.length === 0 || (periodId !== null && course.servicePeriodIds.includes(periodId));

/** コースを選べない理由。お客様に、どの条件に合わないかを示す */
export type CourseProblem =
	| { kind: "min_party"; minParty: number }
	| { kind: "max_party"; maxParty: number }
	| { kind: "weekday"; daysOfWeek: readonly number[] }
	/** 提供の期間（日付）の前・後 */
	| { kind: "not_started"; from: string }
	| { kind: "ended"; until: string }
	/** 選んだ席の種類では提供しない */
	| { kind: "seat_type" }
	/** 選んだ時刻では提供しない（ランチだけのコースなど） */
	| { kind: "service_period" }
	/** 受付の締切を過ぎた */
	| { kind: "cutoff"; untilMs: number }
	/** 1 日の上限に達した */
	| { kind: "sold_out" };

/** コースの判定に使う条件。空席は見ない */
export type CourseQuery = Pick<
	AvailabilityQuery,
	"serviceDate" | "partySize" | "seatTypeId" | "nowMs" | "course" | "courseQuantity"
>;
export type CourseDay = Pick<AvailabilityDay, "isHoliday" | "courseSoldCount">;

/** その日にコースを選べない理由。選べるなら null。予約の可否の判定（rejectCourse）と、一覧に示す理由は、必ずここで決める */
export function courseProblemOn(
	rules: Pick<AvailabilityRules, "timeZone" | "holidayRule">,
	query: CourseQuery,
	day: CourseDay,
): CourseProblem | null {
	const { course, partySize, serviceDate, seatTypeId } = query;
	if (!course) return null;
	const { minParty, maxParty, daysOfWeek = [], availableFrom: from, availableUntil: until, seatTypeIds } = course;
	if (partySize < minParty) return { kind: "min_party", minParty };
	if (partySize > maxParty) return { kind: "max_party", maxParty };
	const weekday = effectiveWeekday(serviceDate, day.isHoliday, rules.holidayRule);
	if (daysOfWeek.length > 0 && !daysOfWeek.includes(weekday)) return { kind: "weekday", daysOfWeek };
	if (from !== null && serviceDate < from) return { kind: "not_started", from };
	if (until !== null && serviceDate > until) return { kind: "ended", until };
	if (seatTypeIds.length > 0 && seatTypeId !== null && !seatTypeIds.includes(seatTypeId)) return { kind: "seat_type" };
	if (course.cutoffDays !== null && course.cutoffDays !== undefined) {
		const day0 = addDays(serviceDate, -course.cutoffDays);
		const untilMs = toInstant(day0, course.cutoffMinute ?? 1440, rules.timeZone).getTime();
		if (query.nowMs > untilMs) return { kind: "cutoff", untilMs };
	}
	if (course.dailyLimit !== null && course.dailyLimit !== undefined) {
		if (day.courseSoldCount === undefined) throw new Error("COURSE_SOLD_COUNT_REQUIRED");
		if (day.courseSoldCount + (query.courseQuantity ?? partySize) > course.dailyLimit) return { kind: "sold_out" };
	}
	return null;
}

/** その日のコースを受けられない理由。受けられるなら null */
export function rejectCourse(
	rules: Pick<AvailabilityRules, "timeZone" | "holidayRule">,
	query: CourseQuery,
	day: CourseDay,
): RejectReason | null {
	const problem = courseProblemOn(rules, query, day);
	if (!problem) return null;
	if (problem.kind === "cutoff") return "course_cutoff";
	return problem.kind === "sold_out" ? "course_sold_out" : "course_unavailable";
}

/** 時刻に関係なく、その日・その人数・そのコースを受けられない理由（店の人には営業日かどうかだけ） */
function rejectDay(rules: AvailabilityRules, query: AvailabilityQuery, day: AvailabilityDay): RejectReason | null {
	const periods = periodsFor(rules.periods, query.serviceDate, day.overrides, holidayOf(rules, day));
	if (periods.length === 0 && !query.keepsStart) return "closed_day";
	if (query.channel === "staff") return null;
	const isPaused = rules.webPausedUntilMs !== null && query.nowMs < rules.webPausedUntilMs;
	if (!query.keepsStart && (!rules.webEnabled || isPaused)) return "web_closed";
	if (query.partySize < rules.webMinParty || query.partySize > rules.webMaxParty) return "party_out_of_range";
	if (!query.keepsStart && query.serviceDate > addDays(query.today, rules.webMaxDaysAhead)) return "too_far";
	return rejectCourse(rules, query, day);
}

/** 売ってよい卓。席の種類の限られたコースと、早い時期の最低人数で絞る */
type SellableTables = { all: ReadonlySet<string> | undefined; early: ReadonlySet<string> | undefined };

function sellableTables(
	rules: AvailabilityRules,
	query: AvailabilityQuery,
	plan: SeatingPlan,
	stoppedSeatTypeIds: readonly string[],
): SellableTables {
	const seatTypeIds = query.course?.seatTypeIds ?? [];
	const all =
		seatTypeIds.length === 0 && stoppedSeatTypeIds.length === 0
			? query.allowedTableIds
			: new Set(
					plan.tableIdsWhere(
						(table) =>
							(!query.allowedTableIds || query.allowedTableIds.has(table.id)) &&
							(seatTypeIds.length === 0 || seatTypeIds.includes(table.seatTypeId)) &&
							!stoppedSeatTypeIds.includes(table.seatTypeId),
					),
				);
	const days = rules.earlyMinPartyDays ?? null;
	if (days === null || query.serviceDate < addDays(query.today, days)) return { all, early: undefined };
	const early = plan.tableIdsWhere(
		(table) => (!all || all.has(table.id)) && (table.earlyMinParty ?? 1) <= query.partySize,
	);
	return { all, early: new Set(early) };
}

type JudgeContext = {
	rules: AvailabilityRules;
	query: AvailabilityQuery;
	day: AvailabilityDay;
	/** 席の種類だけ受付を止めている時間は、その種類の卓を売らない */
	tablesAt: (minute: number) => SellableTables & { isSeatTypeStopped: boolean };
	limits: SeatingLimits | undefined;
};

function judgeContext(
	rules: AvailabilityRules,
	query: AvailabilityQuery,
	day: AvailabilityDay,
	limits: SeatingLimits | undefined,
): JudgeContext {
	const stops = query.channel === "staff" ? [] : day.overrides.filter((o) => o.kind === "web_stop" && o.seatTypeId);
	// 同じ集まりは使い回す。配席は «売ってよい卓» の集まりごとに候補を覚えている
	const known = new Map<string, SellableTables & { isSeatTypeStopped: boolean }>();
	const tablesAt = (minute: number) => {
		const stopped = stops.filter((o) => inWindow(o, minute)).map((o) => o.seatTypeId!);
		const key = stopped.sort().join("|");
		const tables = known.get(key) ?? {
			...sellableTables(rules, query, day.plan, stopped),
			isSeatTypeStopped: query.seatTypeId !== null && stopped.includes(query.seatTypeId),
		};
		known.set(key, tables);
		return tables;
	};
	return { rules, query, day, limits, tablesAt };
}

/** 日・コース・営業時間を確かめたあとの、1 つの時刻の判定 */
function judge(ctx: JudgeContext, minute: number, servicePeriodId: string | null): StartJudgement {
	const { rules, query, day, limits } = ctx;
	const tables = ctx.tablesAt(minute);
	const isStaff = query.channel === "staff";
	const course = query.course ?? null;
	const duration = query.durationMinutes ?? resolveDurationMinutes(rules, query.partySize, servicePeriodId, course);
	const startMs = toInstant(query.serviceDate, minute, rules.timeZone).getTime();
	const endMs = startMs + duration * 60_000;
	const base = { minute, startMs, endMs, servicePeriodId, shortStay: null, moveProposal: null, remainingTables: 0 };
	const reject = (reason: RejectReason, canOverride = false, extra: Partial<StartJudgement> = {}): StartJudgement => ({
		...base,
		isAvailable: false,
		reason,
		canOverride,
		tableIds: [],
		moves: [],
		...extra,
	});

	// 店の人は、いま来た客を少し前の時刻で受けることがある
	if (
		!isStaff &&
		!query.keepsStart &&
		startMs < query.nowMs + Math.max(rules.webLeadMinutes, course?.leadMinutes ?? 0) * 60_000
	) {
		return reject("too_late");
	}
	if (tables.isSeatTypeStopped && !query.keepsStart) return reject("web_closed");
	if (!query.isTableChosen && day.privateHires?.some((hire) => overlaps(hire, { startMs, endMs }))) {
		return reject("private_hire");
	}

	const stay = (minutes: number) => ({
		startMs,
		// 片付けの時間まで空いていないと、次の組を待たせる
		endMs: startMs + (minutes + rules.turnoverMinutes) * 60_000,
	});
	if (query.isPrivateHire) {
		if (!day.occupancy) throw new Error("OCCUPANCY_REQUIRED");
		const tableIds = day.plan.tableIdsWhere(() => true);
		if (day.occupancy.some((other) => overlaps(other, stay(duration)))) {
			return reject("private_hire_conflict", isStaff, { tableIds });
		}
		return { ...base, isAvailable: true, reason: null, canOverride: false, tableIds, moves: [] };
	}

	const place = (minutes: number, allowedTableIds: ReadonlySet<string> | undefined) => {
		const request: SeatingRequest = {
			partySize: query.partySize,
			...stay(minutes),
			seatTypeId: query.seatTypeId,
			allowedTableIds,
		};
		return { request, result: day.plan.tryPlace(request, limits) };
	};
	const { request, result: placement } = query.isTableChosen
		? { request: null, result: { ok: true as const, tableIds: [], moves: [] } }
		: place(duration, tables.early ?? tables.all);
	if (!placement.ok) {
		if (tables.early) {
			const later = place(duration, tables.all).result;
			if (later.ok) {
				return reject("early_min_party", isStaff, { tableIds: later.tableIds, moves: later.moves });
			}
		}
		if (placement.reason === "no_table_for_party") return reject("no_table_for_party");
		// 調べ切れなかったときは «満席» として扱う（入ると言って断るより安全な側）
		return reject("full", false, {
			shortStay: findShortStay(),
			moveProposal: (request && day.proposeMoves?.(request)) ?? null,
		});
	}
	const placed = {
		tableIds: placement.tableIds,
		moves: placement.moves,
		remainingTables: placement.moves.length > 0 || !request ? 0 : day.plan.countOpen(request),
	};
	if (!isStaff && (rules.keepFreeTables ?? 0) > 0 && placed.remainingTables <= rules.keepFreeTables!) {
		return reject("kept_for_store");
	}

	const sameStart = day.arrivals.filter((arrival) => arrival.startMs === startMs);
	const covers = sameStart.reduce((sum, arrival) => sum + arrival.partySize, 0);
	if (
		(rules.arrivalMaxGroups !== null && sameStart.length + 1 > rules.arrivalMaxGroups) ||
		(rules.arrivalMaxCovers !== null && covers + query.partySize > rules.arrivalMaxCovers)
	) {
		return isStaff ? reject("arrival_limit", true, placed) : reject("arrival_limit");
	}
	if (rules.concurrentMaxCovers !== null && rules.concurrentMaxCovers !== undefined) {
		if (!day.occupancy) throw new Error("OCCUPANCY_REQUIRED");
		if (peakCovers(day.occupancy, { startMs, endMs }) + query.partySize > rules.concurrentMaxCovers) {
			return isStaff ? reject("concurrent_limit", true, placed) : reject("concurrent_limit");
		}
	}
	return { ...base, ...placed, isAvailable: true, reason: null, canOverride: false };

	function findShortStay(): ShortStay | null {
		// 時間の決まったコースと、店の人が長さを決めたときは縮めない
		if (course?.durationMinutes || query.durationMinutes) return null;
		const short = matchDurationRule(rules, query.partySize, servicePeriodId)?.shortMinutes;
		if (!short || short >= duration) return null;
		const { result } = place(short, tables.early ?? tables.all);
		if (!result.ok) return null;
		return {
			durationMinutes: short,
			endMs: startMs + short * 60_000,
			tableIds: result.tableIds,
			moves: result.moves,
		};
	}
}

export function findSlots(
	rules: AvailabilityRules,
	query: AvailabilityQuery,
	day: AvailabilityDay,
	limits?: SeatingLimits,
): AvailabilityResult {
	const dayReason = rejectDay(rules, query, day);
	if (dayReason) return { slots: [], dayReason };

	const isStaff = query.channel === "staff";
	const ctx = judgeContext(rules, query, day, limits);
	// 店の人には、コースの規則で受けられない時刻も «超えられる» と付けて見せる（judgeStart と同じ答えにする）
	const courseReason = isStaff ? rejectCourse(rules, query, day) : null;
	const periods = periodsFor(rules.periods, query.serviceDate, day.overrides, holidayOf(rules, day));
	const slots: Slot[] = [];
	const seen = new Set<number>();
	for (const period of [...periods].sort((a, b) => a.startMinute - b.startMinute)) {
		if (!isStaff && !period.isWebOpen) continue;
		if (!courseCoversPeriod(query.course ?? null, period.id)) continue;
		for (const minute of startMinutesOf(period, rules.slotMinutes)) {
			if (seen.has(minute)) continue;
			seen.add(minute);
			if (day.overrides.some((o) => o.kind === "closed" && inWindow(o, minute))) continue;
			if (!isStaff && isWebStopped(day, minute)) continue;
			const slot = { ...judge(ctx, minute, period.id), servicePeriodId: period.id };
			const isOff = courseReason !== null && (slot.isAvailable || slot.canOverride);
			slots.push(isOff ? { ...slot, isAvailable: false, reason: courseReason, canOverride: true } : slot);
		}
	}
	return { slots, dayReason: slots.length === 0 ? "closed_day" : null };
}

/** その時刻を含む営業の枠。いくつもあれば、始まりの遅いほう（ランチとディナーが重なる店） */
export function periodAt(periods: readonly ServicePeriod[], minute: number): ServicePeriod | null {
	const found = periods.filter((period) => period.startMinute <= minute && minute <= period.lastEntryMinute);
	return found.sort((a, b) => b.startMinute - a.startMinute)[0] ?? null;
}

/**
 * 1 つの時刻が入るか。予約を書き込む直前に必ずこれを通す（画面が見た一覧は古いことがある）。
 * 店の人は刻みや営業時間の外でも «超えられる理由つき» で返る。
 */
export function judgeStart(
	rules: AvailabilityRules,
	query: AvailabilityQuery,
	day: AvailabilityDay,
	minute: number,
	limits?: SeatingLimits,
): StartJudgement {
	const isStaff = query.channel === "staff";
	const periods = periodsFor(rules.periods, query.serviceDate, day.overrides, holidayOf(rules, day));
	const period = periodAt(periods, minute);
	const judged = judge(judgeContext(rules, query, day, limits), minute, period?.id ?? null);
	const reject = (reason: RejectReason): StartJudgement => ({
		...judged,
		isAvailable: false,
		reason,
		canOverride: isStaff,
		...(isStaff ? {} : { tableIds: [], moves: [], shortStay: null, moveProposal: null, remainingTables: 0 }),
	});

	const isClosedNow = day.overrides.some((o) => o.kind === "closed" && inWindow(o, minute));
	const outOfRule = ((): RejectReason | null => {
		const dayReason = rejectDay(rules, query, day);
		if (dayReason) return dayReason;
		if (query.keepsStart) return isStaff ? rejectCourse(rules, query, day) : null;
		if (isClosedNow) return "closed_day";
		if (!period) return "outside_hours";
		if (!courseCoversPeriod(query.course ?? null, period.id)) return "course_unavailable";
		if (isStaff) return rejectCourse(rules, query, day);
		if (!period.isWebOpen || isWebStopped(day, minute)) return "web_closed";
		return startMinutesOf(period, rules.slotMinutes).includes(minute) ? null : "outside_hours";
	})();
	if (!outOfRule) return judged;
	// 卓が無いときは、超えられない «満席» のほうを伝える（規則を超えても入らないため）。
	// 貸切でほかの組と重なるときも、時間外だと言って隠さない（受ければ、今いる客と重なる）
	const isBlocked = !judged.canOverride || judged.reason === "private_hire_conflict";
	if (isStaff && !judged.isAvailable && isBlocked) return judged;
	return reject(outOfRule);
}

/** 希望の時刻が無理なとき、近い順に別の時刻を返す */
export function nearestAvailable(slots: readonly Slot[], minute: number, count = 3): Slot[] {
	return slots
		.filter((slot) => slot.isAvailable)
		.sort((a, b) => Math.abs(a.minute - minute) - Math.abs(b.minute - minute) || a.minute - b.minute)
		.slice(0, count);
}
