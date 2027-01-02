import type { InboxEntry } from "@shared/contracts/inbox";
import { toServiceTime } from "@shared/domain/serviceDate";

/** 台帳に登録できなかった予約を登録する画面。グルメサイトから受け取った日時と人数を入れておく */
export function registerPath(
	storeId: string,
	entry: Pick<InboxEntry, "payload"> | undefined,
	{ timeZone, dayEndHour }: { timeZone: string; dayEndHour: number },
): string {
	const { startMs, partySize } = entry?.payload ?? {};
	const at = typeof startMs === "number" ? toServiceTime(new Date(startMs), timeZone, dayEndHour) : null;
	const params = new URLSearchParams({
		...(at && { date: at.serviceDate, at: String(at.minute) }),
		...(typeof partySize === "number" && { party: String(partySize) }),
	});
	return `/app/${storeId}/reservations/new${params.size > 0 ? `?${params}` : ""}`;
}
