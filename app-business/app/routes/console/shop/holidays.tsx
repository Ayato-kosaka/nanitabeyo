import { useState } from "react";
import type { StoreCalendar } from "@shared/contracts/stores";
import { toServiceTime } from "@shared/domain/serviceDate";
import { useSettingsQuery } from "../../../features/store-setup/api";
import { FIRST_MONTHS, HolidaysView, MAX_MONTHS, rangeOf } from "../../../features/store-setup/holidays/HolidaysView";
import { holidayMessages } from "../../../features/store-setup/holidays/messages";
import { Loaded } from "../../../features/store-setup/SettingsPage";
import { useT } from "../../../lib/i18n";
import { useStore } from "../../../lib/store";
import { navMessages } from "../../../nav/messages";
import { Button, Page } from "../../../ui";

export default function HolidaysScreen() {
	const t = useT(holidayMessages);
	const nav = useT(navMessages);
	const { store } = useStore();
	// 端末の時計の地域ではなく、店の今日
	const [today] = useState(() => toServiceTime(new Date(), store.timeZone, store.dayEndHour).serviceDate);
	const [months, setMonths] = useState(FIRST_MONTHS);
	const [openDate, setOpenDate] = useState<string | null>(null);
	const calendar = useSettingsQuery<StoreCalendar>(store.id, "/special-days", {
		query: rangeOf(today, months),
		keepsPrevious: true,
	});
	return (
		<Page
			title={nav("holidays")}
			lead={t("lead")}
			actions={
				calendar.data && (
					<Button variant="primary" onClick={() => setOpenDate(calendar.data.today)}>
						{t("add")}
					</Button>
				)
			}>
			<Loaded query={calendar}>
				{(data) => (
					<HolidaysView
						calendar={data}
						months={months}
						onMore={months < MAX_MONTHS ? () => setMonths(MAX_MONTHS) : null}
						openDate={openDate}
						onOpen={setOpenDate}
					/>
				)}
			</Loaded>
		</Page>
	);
}
