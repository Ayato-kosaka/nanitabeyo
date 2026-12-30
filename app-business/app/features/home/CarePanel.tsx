import type { LedgerState, Reservation } from "@shared/domain/ledger/types";
import { useT } from "../../lib/i18n";
import { useStore } from "../../lib/store";
import { formatTime } from "../../lib/time";
import { Badge, List, ListRow, Panel, TextLink } from "../../ui";
import { AllergyTag, useGuestLabel } from "../ledger";
import { homeMessages } from "./messages";
import { hasCome, isLargeParty, type CourseCount } from "./today";
import type { TableOf } from "./useTableOf";

const SHOWN = 8;

/** 事前に把握する必要がある予約（アレルギー・記念日・団体・メモ） */
export function CarePanel({
	state,
	rows,
	tableOf,
}: {
	state: LedgerState;
	rows: readonly Reservation[];
	tableOf: TableOf;
}) {
	const t = useT(homeMessages);
	const guestLabel = useGuestLabel();
	const { store } = useStore();
	const kinds = [
		{ kind: t("allergy"), n: rows.filter((row) => row.allergies.length > 0).length },
		{ kind: t("occasion"), n: rows.filter((row) => row.occasion).length },
		{ kind: t("privateHire"), n: rows.filter((row) => row.isPrivateHire).length },
		{ kind: t("large"), n: rows.filter((row) => isLargeParty(row) && !row.isPrivateHire).length },
		{ kind: t("memo"), n: rows.filter((row) => row.staffNote).length },
	].filter(({ n }) => n > 0);
	const all = `/app/${store.id}/ledger/list?date=${state.serviceDate}`;
	return (
		<Panel
			title={t("care")}
			description={kinds.map((one) => t("careKinds", one)).join("・")}
			aside={<TextLink to={all}>{t("showAll")}</TextLink>}
			footer={rows.length > SHOWN && t("careMore", { n: rows.length - SHOWN })}>
			<List label={t("care")}>
				{rows.slice(0, SHOWN).map((row) => (
					<ListRow
						key={row.id}
						to={`/app/${store.id}/reservations/${row.id}?date=${state.serviceDate}`}
						leading={
							<span className="w-12 shrink-0 text-body font-bold tabular-nums">
								{formatTime(row.startMs, state.timeZone, state.settings.dayEndHour)}
							</span>
						}
						title={
							<span className="flex flex-wrap items-center gap-x-2.5 gap-y-1">
								<span>
									{guestLabel(row)} {t("people", { n: row.partySize })}
								</span>
								<AllergyTag items={row.allergies} />
								{hasCome(row) && <span className="text-sub text-ink-3">{t("arrivedMark")}</span>}
								{row.occasion && <Badge>{row.occasion}</Badge>}
								{row.isPrivateHire ? (
									<Badge>{t("privateHire")}</Badge>
								) : (
									isLargeParty(row) && <Badge>{t("large")}</Badge>
								)}
							</span>
						}
						description={row.staffNote || undefined}
						trailing={<span className="shrink-0 text-data text-ink-2">{tableOf(row)}</span>}
					/>
				))}
			</List>
		</Panel>
	);
}

/** コースごとの数。仕込みの量を決めるために、1 日の合計と、まだ来店していない組の分を分けて示す */
export function CoursesPanel({
	courses,
	isToday,
	className,
}: {
	courses: readonly CourseCount[];
	isToday: boolean;
	className?: string;
}) {
	const t = useT(homeMessages);
	const sum = (key: "count" | "toCome") => courses.reduce((total, course) => total + course[key], 0);
	return (
		<Panel
			className={className}
			title={t(isToday ? "courseToday" : "course")}
			description={[t("courseTotal", { n: sum("count") }), isToday && t("courseToCome", { n: sum("toCome") })]
				.filter(Boolean)
				.join("・")}>
			<List label={t("course")}>
				{courses.map((course) => (
					<ListRow
						key={course.name}
						title={course.name}
						trailing={
							<span className="flex shrink-0 items-baseline gap-2.5">
								{isToday && course.toCome > 0 && course.toCome < course.count && (
									<span className="text-sub text-ink-3">{t("courseToCome", { n: course.toCome })}</span>
								)}
								<span className="text-data font-bold">{t("courseCount", { n: course.count })}</span>
							</span>
						}
					/>
				))}
			</List>
		</Panel>
	);
}
