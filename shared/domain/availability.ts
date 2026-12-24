/**
 * #2194 «何時なら入るか» の判定（正本）。
 *
 * 【設計】
 * - 客の予約ページ・電話・AI・提携サイトへ渡す空き・店の画面が、すべてこの関数の答えを使う。
 * - 断ったときは理由を返す。画面の文言・別の時刻の案内・«断った予約» の記録に使うため、
 *   «無し» だけを返さない。
 * - 店の人は警告つきで規則を超えられる（`channel: "staff"`）。卓が無いことだけは超えられない。
 */
import { SeatingPlan, type SeatingLimits, type SeatingMove } from "./seating";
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
};

export type CalendarOverride = {
	kind: "closed" | "web_stop" | "special_hours";
	startMinute: number | null;
	endMinute: number | null;
};

export type DurationRule = {
	minParty: number;
	maxParty: number;
	servicePeriodId: string | null;
	durationMinutes: number;
};

export type AvailabilityCourse = {
	minParty: number;
	maxParty: number;
	durationMinutes: number | null;
	leadMinutes: number;
	availableFrom: string | null;
	availableUntil: string | null;
	servicePeriodIds: readonly string[];
	seatTypeIds: readonly string[];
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
	allowedTableIds?: ReadonlySet<string>;
};

export type AvailabilityDay = {
	overrides: readonly CalendarOverride[];
	/** その日に来る組。同じ開始時刻の上限を数える */
	arrivals: readonly { startMs: number; partySize: number }[];
	plan: SeatingPlan;
};

export type RejectReason =
	| "web_closed"
	| "party_out_of_range"
	| "too_far"
	| "closed_day"
	| "course_unavailable"
	| "too_late"
	| "arrival_limit"
	| "no_table_for_party"
	| "full";

export type Slot = {
	minute: number;
	startMs: number;
	/** 客に伝える退店の時刻（片付けの時間は含まない） */
	endMs: number;
	servicePeriodId: string;
	isAvailable: boolean;
	reason: RejectReason | null;
	/** 店の人が警告つきで超えられる理由か */
	canOverride: boolean;
	tableIds: readonly string[];
	moves: readonly SeatingMove[];
};

export type AvailabilityResult = { slots: readonly Slot[]; dayReason: RejectReason | null };

export function resolveDurationMinutes(
	rules: Pick<AvailabilityRules, "durationRules" | "defaultDurationMinutes">,
	partySize: number,
	servicePeriodId: string,
	course?: AvailabilityCourse | null,
): number {
	if (course?.durationMinutes) return course.durationMinutes;
	const matching = rules.durationRules.filter(
		(rule) =>
			rule.minParty <= partySize &&
			partySize <= rule.maxParty &&
			(rule.servicePeriodId === null || rule.servicePeriodId === servicePeriodId),
	);
	// 時間帯を指定した規則を、指定しない規則より優先する
	const found = matching.find((rule) => rule.servicePeriodId !== null) ?? matching[0];
	return found?.durationMinutes ?? rules.defaultDurationMinutes;
}

/** その日に受ける営業の枠。臨時休業なら空。特別営業の時間は «入店を受ける時間» として扱う */
export function periodsFor(
	periods: readonly ServicePeriod[],
	serviceDate: string,
	overrides: readonly CalendarOverride[],
): ServicePeriod[] {
	if (overrides.some((o) => o.kind === "closed" && o.startMinute === null)) return [];
	const weekday = dayOfWeek(serviceDate);
	const regular = periods.filter((period) => period.daysOfWeek.includes(weekday));
	const special = overrides.filter((o) => o.kind === "special_hours" && o.startMinute !== null && o.endMinute !== null);
	if (special.length === 0) return regular;
	const base = regular[0] ?? periods[0];
	if (!base) return [];
	return special.map((o) => ({
		...base,
		startMinute: o.startMinute!,
		endMinute: o.endMinute!,
		lastEntryMinute: o.endMinute!,
	}));
}

const inWindow = (o: CalendarOverride, minute: number) =>
	(o.startMinute === null || o.startMinute <= minute) && (o.endMinute === null || minute < o.endMinute);

export function findSlots(
	rules: AvailabilityRules,
	query: AvailabilityQuery,
	day: AvailabilityDay,
	limits?: SeatingLimits,
): AvailabilityResult {
	const isStaff = query.channel === "staff";
	const none = (dayReason: RejectReason): AvailabilityResult => ({ slots: [], dayReason });

	const periods = periodsFor(rules.periods, query.serviceDate, day.overrides);
	if (periods.length === 0) return none("closed_day");
	if (!isStaff) {
		const isPaused = rules.webPausedUntilMs !== null && query.nowMs < rules.webPausedUntilMs;
		if (!rules.webEnabled || isPaused) return none("web_closed");
		if (query.partySize < rules.webMinParty || query.partySize > rules.webMaxParty) return none("party_out_of_range");
		if (query.serviceDate > addDays(query.today, rules.webMaxDaysAhead)) return none("too_far");
	}
	const course = query.course ?? null;
	const isCourseOffDay =
		course !== null &&
		((course.availableFrom !== null && query.serviceDate < course.availableFrom) ||
			(course.availableUntil !== null && query.serviceDate > course.availableUntil) ||
			query.partySize < course.minParty ||
			query.partySize > course.maxParty);
	if (isCourseOffDay && !isStaff) return none("course_unavailable");

	const slots: Slot[] = [];
	const seen = new Set<number>();
	for (const period of [...periods].sort((a, b) => a.startMinute - b.startMinute)) {
		if (!isStaff && !period.isWebOpen) continue;
		if (course && course.servicePeriodIds.length > 0 && !course.servicePeriodIds.includes(period.id)) continue;
		const duration = resolveDurationMinutes(rules, query.partySize, period.id, course);
		for (let minute = period.startMinute; minute <= period.lastEntryMinute; minute += rules.slotMinutes) {
			if (seen.has(minute)) continue;
			seen.add(minute);
			if (day.overrides.some((o) => o.kind === "closed" && inWindow(o, minute))) continue;
			if (!isStaff && day.overrides.some((o) => o.kind === "web_stop" && inWindow(o, minute))) continue;

			const startMs = toInstant(query.serviceDate, minute, rules.timeZone).getTime();
			const endMs = startMs + duration * 60_000;
			const base = { minute, startMs, endMs, servicePeriodId: period.id };
			const reject = (reason: RejectReason, canOverride: boolean) =>
				slots.push({ ...base, isAvailable: false, reason, canOverride, tableIds: [], moves: [] });

			const lead = isStaff ? 0 : Math.max(rules.webLeadMinutes, course?.leadMinutes ?? 0);
			// 店の人は、いま来た客を少し前の時刻で受けることがある
			if (!isStaff && startMs < query.nowMs + lead * 60_000) {
				reject("too_late", false);
				continue;
			}

			const placement = day.plan.tryPlace(
				{
					partySize: query.partySize,
					startMs,
					endMs: endMs + rules.turnoverMinutes * 60_000,
					seatTypeId: query.seatTypeId,
					allowedTableIds: query.allowedTableIds,
				},
				limits,
			);
			if (!placement.ok) {
				// 調べ切れなかったときは «満席» として扱う（入ると言って断るより安全な側）
				reject(placement.reason === "no_table_for_party" ? "no_table_for_party" : "full", false);
				continue;
			}
			const sameStart = day.arrivals.filter((arrival) => arrival.startMs === startMs);
			const covers = sameStart.reduce((sum, arrival) => sum + arrival.partySize, 0);
			const isOverArrival =
				(rules.arrivalMaxGroups !== null && sameStart.length + 1 > rules.arrivalMaxGroups) ||
				(rules.arrivalMaxCovers !== null && covers + query.partySize > rules.arrivalMaxCovers);
			if (isOverArrival) {
				if (!isStaff) {
					reject("arrival_limit", false);
					continue;
				}
				slots.push({
					...base,
					isAvailable: false,
					reason: "arrival_limit",
					canOverride: true,
					tableIds: placement.tableIds,
					moves: placement.moves,
				});
				continue;
			}
			slots.push({
				...base,
				isAvailable: true,
				reason: null,
				canOverride: false,
				tableIds: placement.tableIds,
				moves: placement.moves,
			});
		}
	}
	return { slots, dayReason: slots.length === 0 ? "closed_day" : null };
}

/** 希望の時刻が無理なとき、近い順に別の時刻を返す */
export function nearestAvailable(slots: readonly Slot[], minute: number, count = 3): Slot[] {
	return slots
		.filter((slot) => slot.isAvailable)
		.sort((a, b) => Math.abs(a.minute - minute) - Math.abs(b.minute - minute) || a.minute - b.minute)
		.slice(0, count);
}
