import { useT } from "../../../lib/i18n";
import { ChipGroup, RadioList } from "../../../ui";
import { menuMessages } from "../messages";
import { Panel } from "../Panel";
import { SERVE_CHOICES } from "../serving";
import { SLOT_CHOICES, slotChoiceOf } from "../slots";
import { withSlots } from "./draft";
import { readingMessages } from "./messages";
import type { ReadingPlan } from "./plan";
import type { Reading } from "./useReading";

/** 全件が同じ値の場合だけ、選択済みとして表示する */
const same = <T,>(values: readonly (T | null)[]): T | null =>
	values.every((value) => value === values[0]) ? (values[0] ?? null) : null;

/** 読み取ったすべての料理に適用する設定 */
export function RegisterSettings({
	reading,
	plan,
	isPublishing,
	onPublishingChange,
}: {
	reading: Reading;
	plan: ReadingPlan;
	isPublishing: boolean;
	onPublishingChange: (isPublishing: boolean) => void;
}) {
	const t = useT(readingMessages);
	const common = useT(menuMessages);
	const { rows, setAllRows } = reading;
	const { creates } = plan;
	const tax = same(rows.map((row) => (row.isTaxIncluded ? ("in" as const) : ("out" as const))));
	const slots = same(rows.map((row) => slotChoiceOf(row.servingSlots)));
	/** 選択済みの値が無い理由と、選択した場合に変わる範囲 */
	const scopeOf = (value: string | null) => t(value === null ? "settingsMixed" : "settingsAll");
	const decided = creates.filter(({ row }) => row.category !== null).length;
	return (
		<Panel title={t("settings")}>
			<div className="@container">
				<div className="grid gap-5 @min-[720px]:grid-cols-2">
					<div className="flex flex-col gap-5">
						<div className="flex flex-col items-start gap-2">
							<h3 className="text-body font-semibold">{t("tax")}</h3>
							<ChipGroup
								label={t("tax")}
								options={[
									{ value: "in", label: t("taxIncluded") },
									{ value: "out", label: t("taxExcluded") },
								]}
								value={tax}
								onChange={(value) =>
									setAllRows((row) => ({ ...row, isTaxIncluded: value === "in", isTaxStated: true }))
								}
							/>
							<p className="text-note text-ink-3">{scopeOf(tax)}</p>
							<p className="-mt-1 text-note text-ink-3">{t("taxHint")}</p>
						</div>
						<div className="flex flex-col items-start gap-2">
							<h3 className="text-body font-semibold">{t("slots")}</h3>
							<ChipGroup
								label={t("slots")}
								options={SERVE_CHOICES.map((key) => ({ value: key, label: common(`serve_${key}`) }))}
								value={slots}
								onChange={(key) => setAllRows((row) => withSlots(row, SLOT_CHOICES[key]))}
							/>
							<p className="text-note text-ink-3">{scopeOf(slots)}</p>
						</div>
					</div>
					{creates.length > 0 && (
						<div className="flex flex-col gap-2">
							<h3 className="text-body font-semibold">{t("listing")}</h3>
							<p className="text-note text-ink-3">{t("listingBody")}</p>
							<RadioList
								label={t("listing")}
								value={isPublishing && decided > 0 ? "public" : "hidden"}
								onChange={(value) => onPublishingChange(value === "public")}
								options={[
									{ value: "hidden", label: t("listing_hidden"), description: t("listing_hidden_body") },
									{
										value: "public",
										label: t("listing_public"),
										description: t("listing_public_body", { n: decided, left: creates.length - decided }),
										disabledReason: decided === 0 ? t("listing_public_none") : undefined,
									},
								]}
							/>
						</div>
					)}
				</div>
			</div>
		</Panel>
	);
}
