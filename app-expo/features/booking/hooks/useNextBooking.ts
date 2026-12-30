import { useMemo } from "react";
import { useAuth } from "@/contexts/AuthProvider";
import { byStart, isUpcoming } from "@/features/booking/lib/status";
import { useBookingFormat } from "@/features/booking/lib/format";
import { useBookingsStore } from "@/features/booking/stores/useBookingsStore";

/** マイページの «予約履歴» に添える、次の予約の日時と店名。次の予約が無いときは null */
export function useNextBooking(): string | null {
	const userId = useAuth().user?.id;
	const format = useBookingFormat();
	const items = useBookingsStore((state) => (state.userId === userId ? state.items : null));
	return useMemo(() => {
		const now = Date.now();
		const next = items?.filter((booking) => isUpcoming(booking, now)).sort(byStart(1))[0];
		return next ? `${format.dateTime(next.startMs, next.timeZone)}\u3000${next.storeName}` : null;
	}, [format, items]);
}
