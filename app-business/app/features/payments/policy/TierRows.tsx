import { X } from "lucide-react";
import type { CancelTier } from "@shared/domain/cancellationFee";
import { formatMinute } from "@shared/domain/serviceDate";
import { useT } from "../../../lib/i18n";
import { Button, IconButton, InputWithUnit, Select } from "../../../ui";
import { nextTier, tierKeyOf, withTierKey } from "./draft";
import { policyMessages } from "./messages";

const DAYS = [0, 1, 2, 3, 4, 5, 6, 7, 10, 14, 21, 30];
const HOURS = [1, 2, 3, 6, 12, 24, 48, 72];
const MINUTES = [600, 720, 840, 900, 960, 1020, 1080, 1140, 1200, 1260];
const MAX_TIERS = 10;

/** 割合の欄。1% 単位。空は 0% として扱う */
function Rate({ label, rateBp, onChange }: { label: string; rateBp: number; onChange: (rateBp: number) => void }) {
	return (
		<InputWithUnit
			unit="%"
			aria-label={label}
			inputMode="numeric"
			className="w-24 shrink-0"
			value={String(rateBp / 100)}
			onFocus={(event) => event.currentTarget.select()}
			onChange={(event) => {
				const digits = event.target.value.normalize("NFKC").replace(/\D/g, "").slice(0, 3);
				onChange(Math.min(100, Number(digits)) * 100);
			}}
		/>
	);
}

/** キャンセル料の段。上が «連絡なし»、下へ行くほど早い時期 */
export function TierRows({
	tiers,
	noShowRateBp,
	whenOf,
	onChange,
}: {
	tiers: readonly CancelTier[];
	noShowRateBp: number;
	whenOf: (tier: Pick<CancelTier, "unit" | "before">) => string;
	onChange: (next: { tiers?: CancelTier[]; noShowRateBp?: number }) => void;
}) {
	const t = useT(policyMessages);
	const set = (index: number, tier: CancelTier) =>
		onChange({ tiers: tiers.map((row, at) => (at === index ? tier : row)) });
	return (
		<div className="flex flex-col gap-3">
			<ul className="divide-y divide-line border-y border-line">
				<li className="flex min-h-[60px] items-center justify-between gap-3 py-2">
					<span className="text-body font-semibold">{t("noShow")}</span>
					<div className="flex items-center gap-1">
						<Rate
							label={`${t("noShow")} ${t("tierRate")}`}
							rateBp={noShowRateBp}
							onChange={(rate) => onChange({ noShowRateBp: rate })}
						/>
						{/* 外せない行も、下の行と割合の欄の位置をそろえる */}
						{tiers.length > 0 && <span aria-hidden className="size-tap" />}
					</div>
				</li>
				{tiers.map((tier, index) => {
					const when = whenOf(tier);
					// 一覧に無い時期で決めてある店でも、いまの値を選んだまま見せる
					const keys = new Set([
						...DAYS.map((before) => `day:${before}`),
						...HOURS.map((before) => `hour:${before}`),
						tierKeyOf(tier),
					]);
					const minutes = [...new Set([...MINUTES, ...(tier.minute != null ? [tier.minute] : [])])].sort(
						(a, b) => a - b,
					);
					return (
						<li key={index} className="flex items-start justify-between gap-3 py-2">
							<div className="flex min-w-0 flex-1 flex-wrap gap-2">
								<Select
									aria-label={t("tierWhen")}
									className="w-32"
									value={tierKeyOf(tier)}
									onChange={(key) => set(index, withTierKey(tier, key))}
									options={[...keys].map((key) => {
										const { unit, before } = withTierKey(tier, key);
										return { value: key, label: whenOf({ unit, before }) };
									})}
								/>
								{tier.unit === "day" && (
									<Select
										aria-label={`${when} ${t("tierAt")}`}
										className="w-40"
										value={String(tier.minute ?? "all")}
										onChange={(value) => set(index, { ...tier, minute: value === "all" ? null : Number(value) })}
										options={[
											{ value: "all", label: t("allDay") },
											...minutes.map((minute) => ({ value: String(minute), label: `${formatMinute(minute)}〜` })),
										]}
									/>
								)}
							</div>
							<div className="flex items-center gap-1">
								<Rate
									label={`${when} ${t("tierRate")}`}
									rateBp={tier.rateBp}
									onChange={(rateBp) => set(index, { ...tier, rateBp })}
								/>
								<IconButton
									label={t("tierRemove", { when })}
									onClick={() => onChange({ tiers: tiers.filter((_, at) => at !== index) })}>
									<X aria-hidden className="size-5" />
								</IconButton>
							</div>
						</li>
					);
				})}
			</ul>
			{tiers.length < MAX_TIERS && (
				<Button className="self-start" onClick={() => onChange({ tiers: [...tiers, nextTier(tiers)] })}>
					{t("tierAdd")}
				</Button>
			)}
		</div>
	);
}
