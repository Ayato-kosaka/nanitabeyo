import type { VoiceDraftView } from "@shared/contracts/voice";
import { useT } from "../../lib/i18n";
import { formatDate, formatMinute } from "../../lib/time";
import { voiceMessages } from "./messages";

/** 控えている項目を、決まったものだけ «項目と値» に並べる */
export function useDraftFacts(draft: VoiceDraftView | null): { label: string; value: string }[] {
	const t = useT(voiceMessages);
	if (!draft) return [];
	const { serviceDate, minute, partySize, childCount } = draft;
	const when = [serviceDate && formatDate(serviceDate), minute !== null && formatMinute(minute)]
		.filter(Boolean)
		.join(" ");
	const party =
		partySize === null
			? null
			: childCount
				? t("partyWithChildren", { n: partySize, c: childCount })
				: t("partyOnly", { n: partySize });
	const rows: [string, string | null][] = [
		[t("draftDate"), when],
		[t("draftParty"), party],
		[t("draftSeat"), draft.seatTypeName],
		[t("draftCourse"), draft.courseName],
		[t("draftName"), draft.guestName],
		[t("draftPhone"), draft.phoneLast4 && t("phoneEnding", { digits: draft.phoneLast4 })],
		[t("draftAllergies"), draft.allergies.join("、")],
		[t("draftRequests"), draft.requests.join("、")],
	];
	return rows.flatMap(([label, value]) => (value ? [{ label, value }] : []));
}
