import type { LedgerState, Reservation } from "@shared/domain/ledger/types";
import { tableIdsOf } from "@shared/domain/ledger/select";
import { useT } from "../../lib/i18n";
import { useStore } from "../../lib/store";
import { formatTime } from "../../lib/time";
import { Badge, List, ListRow, Panel, TextLink } from "../../ui";
import { ledgerMessages, tableNames, useGuestLabel } from "../ledger";
import { homeMessages } from "./messages";
import { isLargeParty } from "./today";

const SHOWN = 8;

/** 事前に把握する必要がある予約（アレルギー・記念日・団体・メモ） */
export function CarePanel({ state, rows }: { state: LedgerState; rows: readonly Reservation[] }) {
	const t = useT(homeMessages);
	const shared = useT(ledgerMessages);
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
								{row.allergies.length > 0 && (
									<span className="rounded-s border border-allergy bg-allergy-bg px-1.5 py-0.5 text-sub font-bold text-allergy">
										{shared("allergyLabel", { items: row.allergies.join("・") })}
									</span>
								)}
								{row.occasion && <Badge>{row.occasion}</Badge>}
								{row.isPrivateHire ? (
									<Badge>{t("privateHire")}</Badge>
								) : (
									isLargeParty(row) && <Badge>{t("large")}</Badge>
								)}
							</span>
						}
						description={row.staffNote || undefined}
						trailing={
							<span className="shrink-0 text-data text-ink-2">
								{tableNames(state, tableIdsOf(state, row.id)) || shared("unassigned")}
							</span>
						}
					/>
				))}
			</List>
		</Panel>
	);
}

/** コースごとの人数。仕込みの量を決めるために使う */
export function CoursesPanel({ courses }: { courses: readonly { name: string; count: number }[] }) {
	const t = useT(homeMessages);
	return (
		<Panel title={t("course")}>
			<List label={t("course")}>
				{courses.map((course) => (
					<ListRow
						key={course.name}
						title={course.name}
						trailing={<span className="shrink-0 text-data font-bold">{t("courseCount", { n: course.count })}</span>}
					/>
				))}
			</List>
		</Panel>
	);
}
