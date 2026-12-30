import { googleCalendarUrl, outlookCalendarUrl, toIcs, type CalendarEntry } from "@shared/domain/guestBooking";
import { CalendarPlus } from "lucide-react";
import { useT } from "../../lib/i18n";
import { Button, Menu } from "../../ui";
import { manageMessages } from "./manageMessages";

/** 端末のカレンダーは .ics を開くと «追加» が出る。Web のカレンダーを使う人には、登録の画面を開くリンクも置く */
export function CalendarMenu({ entry, fileName }: { entry: CalendarEntry; fileName: string }) {
	const t = useT(manageMessages);
	const saveFile = () => {
		const url = URL.createObjectURL(new Blob([toIcs(entry, Date.now())], { type: "text/calendar;charset=utf-8" }));
		const link = document.createElement("a");
		link.href = url;
		link.download = fileName;
		link.click();
		setTimeout(() => URL.revokeObjectURL(url), 10_000);
	};
	const openPage = (url: string) => window.open(url, "_blank", "noopener,noreferrer");
	return (
		<Menu
			label={t("calendar")}
			trigger={
				<Button size="l" className="flex-1" icon={<CalendarPlus aria-hidden className="size-5" strokeWidth={1.75} />}>
					{t("calendar")}
				</Button>
			}
			groups={[
				{
					items: [
						{ key: "file", label: t("calendarFile"), onSelect: saveFile },
						{ key: "google", label: t("calendarGoogle"), onSelect: () => openPage(googleCalendarUrl(entry)) },
						{ key: "outlook", label: t("calendarOutlook"), onSelect: () => openPage(outlookCalendarUrl(entry)) },
					],
				},
			]}
		/>
	);
}
