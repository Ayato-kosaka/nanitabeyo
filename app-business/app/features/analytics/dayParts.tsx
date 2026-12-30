import { GUEST_KINDS, type DayReport } from "@shared/contracts/analytics";
import { useT } from "../../lib/i18n";
import { formatMinute } from "../../lib/time";
import { dayMessages } from "./dayMessages";
import { useStamp, type Figures } from "./format";
import { analyticsMessages } from "./messages";
import { Message } from "./parts";

/** #2242 日報の画面と、印刷する 1 枚の両方で使うもの */

/** 翌営業日の準備に要る数 */
export function useNextFacts(next: DayReport["next"], figures: Figures) {
	const t = useT(dayMessages);
	return [
		{ name: t("firstVisit"), value: next.firstMinute === null ? figures.text("groups", null) : formatMinute(next.firstMinute) },
		{ name: t("largeGroups"), value: figures.text("groups", next.largeGroups) },
		{ name: t("newGuests"), value: figures.text("groups", next.newGuestGroups) },
	];
}

export const guestRows = ({ guests }: DayReport) =>
	GUEST_KINDS.map((kind) => ({ kind, groups: guests.find(({ key }) => key === kind)?.current.groups ?? 0 }));
/** 人数のほかに、締めで確かめる数 */
export function useDayFacts({ stay, facts }: DayReport, figures: Figures) {
	const t = useT(dayMessages);
	const common = useT(analyticsMessages);
	const groups = (count: number) => figures.text("groups", count);
	return [
		{ name: t("stay"), value: stay ? common("minutes", { n: Math.round(stay.averageMinutes) }) : common("none") },
		{ name: t("cancelled"), value: groups(facts.cancelled) },
		{ name: t("noShow"), value: groups(facts.noShow) },
	];
}
/** 満席によるお断りと、ほかの予約の席を移して受けた予約（#2303） */
export function useSeatingFacts({ declined, moved }: DayReport, figures: Figures) {
	const t = useT(dayMessages);
	const groups = (count: number) => figures.text("groups", count);
	return [
		{ name: t("declined"), value: groups(declined.groups) },
		...(declined.recovered > 0 ? [{ name: t("recovered"), value: groups(declined.recovered) }] : []),
		...(moved.groups > 0 ? [{ name: t("moved"), value: groups(moved.groups) }] : []),
	];
}

export function Notes({ notes }: { notes: DayReport["notes"] }) {
	const t = useT(dayMessages);
	const stamp = useStamp();
	if (notes.length === 0) return <Message body={t("notesNone")} />;
	return (
		<ul>
			{notes.map((note) => (
				<li key={note.id} className="border-t border-line py-3 break-words whitespace-pre-wrap first:border-t-0 first:pt-0">
					{note.body}
					<small className="block text-sub text-ink-3">
						{stamp(note.createdMs)}
						{note.authorName && `　${note.authorName}`}
					</small>
				</li>
			))}
		</ul>
	);
}
