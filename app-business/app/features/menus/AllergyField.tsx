import { ALLERGEN_WORDS } from "@shared/domain/import/allergens";
import { ALLERGEN_STATUSES } from "@shared/domain/menu";
import { useT } from "../../lib/i18n";
import { ChipMultiGroup, RadioList } from "../../ui";
import type { ItemDraft } from "./itemDraft";
import { menuMessages } from "./messages";
import { useWhen } from "./text";

/** 一覧の先頭が、表示の義務がある 9 品目 */
const REQUIRED_COUNT = 9;
const options = ALLERGEN_WORDS.map(({ code, label }) => ({ value: code, label }));
const GROUPS = [
	{ key: "allergyRequired", options: options.slice(0, REQUIRED_COUNT) },
	{ key: "allergyRecommended", options: options.slice(REQUIRED_COUNT) },
] as const;

/**
 * アレルギーの記載。
 *
 * 【設計】«まだ確かめていない» が初めの値で、こちらから «入っていない» を入れることは無い。
 * 品の名前から «小麦が入っていそう» と勧めることもしない（外れると、客の命に関わる）。
 */
export function AllergyField({
	draft,
	checkedMs,
	onChange,
	error,
}: {
	draft: ItemDraft;
	checkedMs: number | null;
	onChange: (part: Partial<ItemDraft>) => void;
	error: string | null;
}) {
	const t = useT(menuMessages);
	const when = useWhen();
	const choose = (field: "allergens" | "mayContain") => (
		<div className="flex flex-col gap-3">
			{GROUPS.map((group) => {
				const codes: readonly string[] = group.options.map((option) => option.value);
				return (
					<div key={group.key} className="flex flex-col gap-1.5">
						<span className="text-sub text-ink-3">{t(group.key)}</span>
						<ChipMultiGroup
							label={`${t(field === "allergens" ? "allergyContains" : "allergyMay")} ${t(group.key)}`}
							options={group.options}
							value={draft[field].filter((code) => codes.includes(code))}
							onChange={(next) =>
								onChange({ [field]: [...draft[field].filter((code) => !codes.includes(code)), ...next] })
							}
						/>
					</div>
				);
			})}
		</div>
	);
	return (
		<div tabIndex={-1} data-invalid={Boolean(error)} className="flex flex-col gap-3 outline-none">
			<div className="flex flex-wrap items-baseline justify-between gap-x-3">
				<span className="text-body font-semibold">{t("allergy")}</span>
				{checkedMs !== null && draft.allergenStatus !== "unchecked" && (
					<span className="text-note text-ink-3">{t("allergyChecked", { when: when(checkedMs) })}</span>
				)}
			</div>
			<RadioList
				label={t("allergy")}
				value={draft.allergenStatus}
				onChange={(allergenStatus) => onChange({ allergenStatus })}
				options={ALLERGEN_STATUSES.map((value) => ({
					value,
					label: t(`allergy_${value}`),
					description: t(`allergy_${value}_body`),
				}))}
			/>
			{draft.allergenStatus === "listed" && (
				<>
					<p className="text-body font-semibold">{t("allergyContains")}</p>
					{choose("allergens")}
					<details className="border-t border-line pt-1">
						<summary className="flex min-h-tap items-center text-body font-semibold">
							{t("allergyMay")}
							{draft.mayContain.length > 0 && `（${draft.mayContain.length}）`}
						</summary>
						{choose("mayContain")}
					</details>
				</>
			)}
			{error && (
				<p role="alert" className="text-note font-semibold text-danger">
					{error}
				</p>
			)}
		</div>
	);
}
