import type { ReservationImpact } from "@shared/contracts/stores";
import { useLocale, useT } from "../../../lib/i18n";
import { formatDateShort, formatTime, joinDateTime } from "../../../lib/time";
import { List, ListRow, Section } from "../../../ui";
import { impactMessages, impactTitles } from "./messages";
import type { Impact } from "./rules";

/** 保存すると起きることの一覧 */
export function ImpactList({ impacts }: { impacts: readonly Impact[] }) {
	const t = useT(impactMessages);
	return (
		<ul className="flex list-disc flex-col gap-1.5 pl-5 text-body" aria-live="polite">
			{impacts.map(({ key, params }) => (
				<li key={key}>{t(key, params)}</li>
			))}
		</ul>
	);
}

/** 変更中だけ画面に出す «変更による影響»。影響が無いときは、無いと書く */
export function ImpactSection({ impacts, className }: { impacts: readonly Impact[]; className?: string }) {
	const t = useT(impactTitles);
	return (
		<Section title={t("title")} className={className}>
			{impacts.length > 0 ? <ImpactList impacts={impacts} /> : <p className="text-body text-ink-3">{t("none")}</p>}
		</Section>
	);
}

/** 店舗からの連絡が必要になる予約。`toOf` を渡すと、予約の画面を開ける */
export function AffectedReservations({
	impact,
	label,
	timeZone,
	toOf,
}: {
	impact: ReservationImpact;
	label: string;
	timeZone: string;
	toOf?: (reservationId: string) => string;
}) {
	const t = useT(impactTitles);
	const locale = useLocale();
	return (
		<>
			<List label={label}>
				{impact.reservations.map((row) => (
					<ListRow
						key={row.id}
						to={toOf?.(row.id)}
						title={`${row.guestName ? `${row.guestName} 様` : t("noName")}　${t("party", { n: row.partySize })}`}
						description={[
							joinDateTime(formatDateShort(row.serviceDate, locale), formatTime(row.startMs, timeZone)),
							row.phoneTail && t("phoneTail", { tail: row.phoneTail }),
						]
							.filter(Boolean)
							.join("・")}
					/>
				))}
			</List>
			{impact.count > impact.reservations.length && (
				<p className="pt-2 text-note text-ink-3">{t("more", { n: impact.count - impact.reservations.length })}</p>
			)}
		</>
	);
}
