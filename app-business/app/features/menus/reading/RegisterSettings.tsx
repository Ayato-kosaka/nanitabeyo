import type { ServingSlot } from "@shared/domain/menu";
import { useT } from "../../../lib/i18n";
import { ChipGroup, RadioList } from "../../../ui";
import { Panel } from "../Panel";
import type { DraftRow } from "./draft";
import { readingMessages } from "./messages";
import type { Reading } from "./useReading";

const SLOTS = { all: [], lunch: ["lunch"], dinner: ["dinner"] } as const satisfies Record<
	string,
	readonly ServingSlot[]
>;
type SlotKey = keyof typeof SLOTS;
const slotKeyOf = (row: DraftRow): SlotKey | null =>
	row.servingSlots.length === 0 ? "all" : row.servingSlots.length === 1 ? row.servingSlots[0] : null;
/** 全件が同じ値の場合だけ、選択済みとして表示する */
const same = <T,>(values: readonly (T | null)[]): T | null =>
	values.every((value) => value === values[0]) ? (values[0] ?? null) : null;

/** 読み取ったすべての料理に適用する設定 */
export function RegisterSettings({
	reading,
	isPublishing,
	onPublishingChange,
}: {
	reading: Reading;
	isPublishing: boolean;
	onPublishingChange: (isPublishing: boolean) => void;
}) {
	const t = useT(readingMessages);
	const { rows, setRows } = reading;
	const decided = rows.filter(({ category }) => category !== null).length;
	return (
		<Panel title={t("settings")} description={t("settingsBody")}>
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
								value={same(rows.map((row) => (row.isTaxIncluded ? "in" : "out")))}
								onChange={(value) => setRows((all) => all.map((row) => ({ ...row, isTaxIncluded: value === "in" })))}
							/>
							<p className="text-note text-ink-3">{t("taxHint")}</p>
						</div>
						<div className="flex flex-col items-start gap-2">
							<h3 className="text-body font-semibold">{t("slots")}</h3>
							<ChipGroup
								label={t("slots")}
								options={(Object.keys(SLOTS) as SlotKey[]).map((key) => ({ value: key, label: t(`slot_${key}`) }))}
								value={same(rows.map(slotKeyOf))}
								onChange={(key) => setRows((all) => all.map((row) => ({ ...row, servingSlots: SLOTS[key] })))}
							/>
						</div>
					</div>
					<div className="flex flex-col gap-2">
						<h3 className="text-body font-semibold">{t("listing")}</h3>
						<RadioList
							label={t("listing")}
							value={isPublishing && decided > 0 ? "public" : "hidden"}
							onChange={(value) => onPublishingChange(value === "public")}
							options={[
								{ value: "hidden", label: t("listing_hidden"), description: t("listing_hidden_body") },
								{
									value: "public",
									label: t("listing_public"),
									description: t("listing_public_body", { n: decided, left: rows.length - decided }),
									disabledReason: decided === 0 ? t("listing_public_none") : undefined,
								},
							]}
						/>
					</div>
				</div>
			</div>
		</Panel>
	);
}
