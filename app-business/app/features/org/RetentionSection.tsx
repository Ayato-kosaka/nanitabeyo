import { useState } from "react";
import { useT } from "../../lib/i18n";
import { ConfirmDialog, Field, Section, Select, showToast } from "../../ui";
import { orgPath, useSend } from "./api";
import { companyMessages } from "./companyMessages";

const CHOICES = [12, 24, 36, 60, 84, 120];
const NONE = "none";

/** 短くした期間は、その夜から効く。選んだ瞬間には保存せず、何が消えるかを読んでもらう */
export function RetentionSection({
	organizationId,
	months,
	canEdit,
}: {
	organizationId: string;
	months: number | null;
	canEdit: boolean;
}) {
	const t = useT(companyMessages);
	const { send, isBusy } = useSend();
	const [next, setNext] = useState<number | null | undefined>();
	const textOf = (value: number | null) =>
		value === null
			? t("retentionNone")
			: value % 12 === 0
				? t("retentionYears", { n: value / 12 })
				: t("retentionMonths", { n: value });
	const save = async (value: number | null) => {
		const result = await send("PUT", orgPath(organizationId, "/guest-retention"), { months: value });
		setNext(undefined);
		if (result.ok) showToast({ message: t("retentionSaved") });
		else if (result.error) showToast({ message: result.error, tone: "failed" });
	};
	const choices = [...new Set([...CHOICES, ...(months === null ? [] : [months])])].sort((a, b) => a - b);
	return (
		<Section title={t("retention")} description={t("retentionHint")} className="pt-8">
			<Field label={t("retentionPeriod")} className="max-w-64">
				<Select
					value={String(months ?? NONE)}
					disabled={!canEdit || isBusy}
					onChange={(value) => {
						const chosen = value === NONE ? null : Number(value);
						// 延ばす・期限をなくすだけなら、何も消えない
						if (chosen === null || (months !== null && chosen > months)) void save(chosen);
						else setNext(chosen);
					}}
					options={[
						{ value: NONE, label: t("retentionNone") },
						...choices.map((value) => ({ value: String(value), label: textOf(value) })),
					]}
				/>
			</Field>
			<ConfirmDialog
				isOpen={next !== undefined}
				onClose={() => setNext(undefined)}
				onConfirm={() => next !== undefined && void save(next)}
				isBusy={isBusy}
				title={t("retentionTitle", { period: textOf(next ?? null) })}
				body={t("retentionBody")}
				confirmLabel={t("retentionConfirm")}
			/>
		</Section>
	);
}
