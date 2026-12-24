import type { GuestVisit, GuestVisits } from "@shared/contracts/guests";
import { Link } from "react-router";
import { useT } from "../../lib/i18n";
import { useStore } from "../../lib/store";
import { formatTime } from "../../lib/time";
import { Badge, Button, ErrorState, Section, SkeletonRows, type BadgeTone } from "../../ui";
import { sourceMessages, statusMessages } from "../ledger";
import { useDateText, useMoney } from "./format";
import { guestMessages } from "./messages";
import { useReadPages } from "./request";

const TONE: Partial<Record<GuestVisit["status"], BadgeTone>> = {
	requested: "warn",
	confirmed: "ok",
	seated: "ok",
	no_show: "danger",
};

/** 来店と予約を新しい順に。ほかの店の分は、日付と人数だけが返ってくる */
export function VisitList({ guestId }: { guestId: string }) {
	const t = useT(guestMessages);
	const visits = useReadPages<GuestVisits>("guests", `/guests/${guestId}/visits`, { query: { limit: 20 } });
	const rows = visits.data?.pages.flatMap((page) => page.items) ?? [];
	return (
		<Section title={t("visitsTitle")}>
			{visits.isPending ? (
				<SkeletonRows count={4} />
			) : !visits.data ? (
				<ErrorState error={visits.error} onRetry={() => void visits.refetch()} />
			) : rows.length === 0 ? (
				<p className="text-body text-ink-3">{t("visitsEmpty")}</p>
			) : (
				<>
					<ul className="divide-y divide-line border-y border-line">
						{rows.map((visit) => (
							<Visit key={visit.reservationId} visit={visit} />
						))}
					</ul>
					{visits.hasNextPage && (
						<Button
							className="self-center"
							isBusy={visits.isFetchingNextPage}
							onClick={() => void visits.fetchNextPage()}>
							{t("more")}
						</Button>
					)}
				</>
			)}
		</Section>
	);
}

function Visit({ visit }: { visit: GuestVisit }) {
	const t = useT(guestMessages);
	const status = useT(statusMessages);
	const source = useT(sourceMessages);
	const money = useMoney();
	const { text } = useDateText();
	const { store, isDemo } = useStore();
	const isLinked = visit.storeName === null && !isDemo;
	const when = `${text(visit.serviceDate)} ${formatTime(visit.startMs, store.timeZone, store.dayEndHour)}`;
	const notes = [visit.occasion, visit.guestRequest, visit.staffNote].filter(Boolean);
	return (
		<li className="relative flex flex-col gap-1 py-3">
			<p className="flex flex-wrap items-center gap-x-3 gap-y-1">
				{isLinked ? (
					<Link
						to={`/app/${store.id}/reservations/${visit.reservationId}?date=${visit.serviceDate}`}
						className="text-body font-bold underline-offset-4 after:absolute after:inset-0 after:content-[''] hover-fine:underline">
						{when}
					</Link>
				) : (
					<span className="text-body font-bold">{when}</span>
				)}
				<span className="text-body">{t("party", { n: visit.partySize })}</span>
				<Badge tone={TONE[visit.status]}>{status(visit.status)}</Badge>
			</p>
			<p className="text-note text-ink-3">
				{visit.storeName
					? t("otherStore", { store: visit.storeName })
					: [
							visit.tables.length > 0 && t("usualTables", { tables: visit.tables.join("・") }),
							...visit.courses,
							source(visit.source),
							visit.bill && t("bill", { amount: money(visit.bill.amount, visit.bill.currency) }),
						]
							.filter(Boolean)
							.join(" / ")}
			</p>
			{visit.allergies.length > 0 && (
				<p className="text-note font-bold text-allergy">
					{t("allergy")}: {visit.allergies.join("・")}
				</p>
			)}
			{notes.length > 0 && <p className="line-clamp-3 text-note whitespace-pre-line text-ink-2">{notes.join("\n")}</p>}
		</li>
	);
}
