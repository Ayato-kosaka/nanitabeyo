import type { StoreHours, StorePage } from "@shared/contracts/stores";
import { useT } from "../../../lib/i18n";
import { formatPhone } from "../../../lib/phone";
import { Badge, Facts } from "../../../ui";
import { isEmptyWeek, weekSummary } from "../hours/HoursForm";
import { amenityNames, pageMessages, paymentNames, smokingNames } from "./messages";

const yen = (amount: number) => amount.toLocaleString("ja-JP");

/** 客に出る順と同じ並びの下見。入っていない所は «まだありません» と出し、足りないことに気づけるようにする */
export function GuestPreview({ page, hours }: { page: StorePage; hours: StoreHours | undefined }) {
	const t = useT(pageMessages);
	const payment = useT(paymentNames);
	const amenity = useT(amenityNames);
	const smoking = useT(smokingNames);
	const { basic, master, links } = page;
	const phone = basic.phone ?? links.find((link) => link.kind === "phone" && !link.isHidden)?.value;
	const website = basic.website ?? links.find((link) => link.kind === "website" && !link.isHidden)?.value;
	const empty = <span className="text-ink-3">{t("empty")}</span>;
	const features = [
		basic.hasPrivateRoom && "個室",
		basic.canPrivateHire && "貸切",
		basic.hasParking && "駐車場",
		basic.welcomesChildren && "子ども連れ歓迎",
		basic.smoking && smoking(basic.smoking),
		...basic.amenities.map((key) => amenity(key)),
	].filter((item): item is string => Boolean(item));
	return (
		<article className="flex flex-col gap-4 rounded-l border border-line-strong bg-surface p-4">
			<header className="flex flex-col gap-1">
				<h3 className="text-title leading-title font-bold break-words">{master.name}</h3>
				{basic.headline ? <p className="text-body text-ink-2">{basic.headline}</p> : null}
				<p className="text-note text-ink-3">{master.address}</p>
			</header>
			{basic.description && <p className="text-body whitespace-pre-line">{basic.description}</p>}
			<Facts
				items={[
					{
						label: t("hours"),
						value:
							!hours || isEmptyWeek(hours.week) ? (
								empty
							) : (
								<ul className="flex flex-col gap-1">
									{weekSummary(hours.week).map(({ days, slots }) => (
										<li key={days} className="flex flex-wrap gap-x-3">
											<span className="shrink-0">{days}</span>
											<span className="flex flex-wrap gap-x-3">
												{slots.length === 0 && t("closed")}
												{slots.map((slot) => (
													<span key={slot} className="whitespace-nowrap">
														{slot}
													</span>
												))}
											</span>
										</li>
									))}
								</ul>
							),
					},
					{ label: t("phone"), value: phone ? formatPhone(phone) : empty },
					{ label: t("website"), value: website ? <span className="break-all">{website}</span> : empty },
					{ label: t("access"), value: basic.accessNote ?? empty },
					{
						label: t("payment"),
						value: basic.paymentMethods.length > 0 ? basic.paymentMethods.map((key) => payment(key)).join("・") : empty,
					},
					{
						label: t("budget"),
						value:
							basic.budgetLunchAmount === null && basic.budgetDinnerAmount === null
								? empty
								: [
										basic.budgetLunchAmount !== null && t("lunch", { n: yen(basic.budgetLunchAmount) }),
										basic.budgetDinnerAmount !== null && t("dinner", { n: yen(basic.budgetDinnerAmount) }),
									]
										.filter(Boolean)
										.join("・"),
					},
				]}
			/>
			{features.length > 0 && (
				<ul aria-label={t("features")} className="flex flex-wrap gap-1.5">
					{features.map((item) => (
						<li key={item}>
							<Badge>{item}</Badge>
						</li>
					))}
				</ul>
			)}
		</article>
	);
}
