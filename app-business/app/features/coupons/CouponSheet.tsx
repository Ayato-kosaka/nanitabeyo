import type { CouponView } from "@shared/contracts/coupons";
import { COUPON_AUDIENCES, COUPON_BENEFITS, type CouponProblem } from "@shared/domain/coupon";
import { formatMoney } from "@shared/domain/paymentPolicy";
import { useRef, useState } from "react";
import { focusFirstInvalid } from "../../lib/focusInvalid";
import { useLocale, useT } from "../../lib/i18n";
import {
	Button,
	ChipGroup,
	ConfirmDialog,
	DateField,
	Field,
	FormStack,
	Input,
	Notice,
	RadioList,
	Sheet,
	showToast,
	Stepper,
} from "../../ui";
import { AmountInput } from "../menus/AmountInput";
import { hasInvalidAmount, stopAtInvalidAmount } from "../menus/wholeNumber";
import { CouponCard } from "./CouponCard";
import { premiumOf, problemsOf, REUSE_CHOICES, toFields, type CouponDraft } from "./draft";
import { couponMessages } from "./messages";
import { ONCE_DAYS } from "./text";
import type { useCouponWrite } from "./useCoupons";

/** クーポンの作成と変更。公開できない理由は、保存を押す前にその欄の下へ出す */
export function CouponSheet({
	coupon,
	initial,
	currency,
	today,
	write,
	onClose,
}: {
	/** null なら新しいクーポン */
	coupon: CouponView | null;
	initial: CouponDraft;
	currency: string;
	today: string;
	write: ReturnType<typeof useCouponWrite>;
	onClose: () => void;
}) {
	const t = useT(couponMessages);
	const locale = useLocale();
	const money = (minor: number) => formatMoney(minor, currency, locale);
	const [draft, setDraft] = useState(initial);
	const [hasTried, setHasTried] = useState(false);
	const [isLeaving, setIsLeaving] = useState(false);
	const id = useRef(coupon?.id ?? crypto.randomUUID()).current;
	const set = (part: Partial<CouponDraft>) => setDraft((now) => ({ ...now, ...part }));
	const isLocked = coupon?.isLocked ?? false;
	const isDirty = JSON.stringify(toFields(draft)) !== JSON.stringify(toFields(initial));
	const problems = problemsOf(draft, currency);
	const premium = premiumOf(draft);
	const errorOf = (...keys: CouponProblem[]) => {
		const found = hasTried && keys.find((key) => problems.includes(key));
		return found ? t(found) : null;
	};
	// 景品の上限だけは、打った所ですぐ知らせる。全部入れ終わってから «作れません» と言わない
	const isOverLimit = problems.includes("over_premium_limit");

	const save = async () => {
		if (stopAtInvalidAmount()) return;
		setHasTried(true);
		if (problems.length > 0) {
			focusFirstInvalid("[role=dialog]");
			return;
		}
		if (coupon && !isDirty) return onClose();
		const fields = toFields(draft);
		const isSaved = coupon
			? await write.send("PUT", `/coupons/${id}`, { ...fields, lockNo: coupon.lockNo })
			: await write.send("POST", "/coupons", { ...fields, id });
		if (!isSaved) return;
		showToast({ message: t(coupon ? "savedToast" : "createdToast", { title: fields.title }) });
		onClose();
	};
	const earliest = isLocked ? initial.validUntil : draft.validFrom;
	const until = (
		<Field label={t("until")} hint={t("periodHint")} error={errorOf("dates_invalid")}>
			<DateField
				value={draft.validUntil}
				today={today}
				isDisabled={(date) => date < earliest}
				onChange={(validUntil) => validUntil >= earliest && set({ validUntil })}
			/>
		</Field>
	);
	return (
		<>
			<Sheet
				isOpen
				onClose={() => (isDirty || hasInvalidAmount() ? setIsLeaving(true) : onClose())}
				title={t(coupon ? "editTitle" : "createTitle")}
				footer={
					<Button variant="primary" isBusy={write.isBusy} onClick={() => void save()}>
						{t(coupon ? "save" : "publish")}
					</Button>
				}>
				<FormStack>
					{isLocked ? (
						<>
							<Notice title={t("lockedTitle")}>
								<p>{t("lockedBody")}</p>
							</Notice>
							<CouponCard coupon={{ ...toFields(draft), currency }} />
							{until}
						</>
					) : (
						<>
							<Field label={t("name")} isRequired hint={t("nameHint")} error={errorOf("title_length")}>
								<Input value={draft.title} maxLength={60} onChange={(event) => set({ title: event.target.value })} />
							</Field>
							<Field label={t("kind")}>
								<RadioList
									label={t("kind")}
									options={COUPON_BENEFITS.map((value) => ({ value, label: t(`kind_${value}`) }))}
									value={draft.benefitKind}
									onChange={(benefitKind) => set({ benefitKind })}
								/>
							</Field>
							{draft.benefitKind === "item" && (
								<>
									<Field
										label={t("itemPrice")}
										isRequired
										hint={t("itemPriceHint")}
										error={errorOf("benefit_required")}>
										<AmountInput
											unit={t("yen")}
											className="w-44"
											value={draft.benefitMinor}
											onChange={(benefitMinor) => set({ benefitMinor })}
										/>
									</Field>
									<Field label={t("perParty")}>
										<Stepper
											value={draft.perPartyLimit}
											min={1}
											max={20}
											unit={t("countUnit")}
											onChange={(perPartyLimit) => set({ perPartyLimit })}
										/>
									</Field>
								</>
							)}
							{draft.benefitKind === "amount_off" && (
								<Field label={t("amountOff")} isRequired error={errorOf("benefit_required")}>
									<AmountInput
										kind="amount"
										unit={t("yen")}
										className="w-44"
										value={draft.benefitMinor}
										onChange={(benefitMinor) => set({ benefitMinor })}
									/>
								</Field>
							)}
							{draft.benefitKind === "percent_off" && (
								<Field label={t("percentOff")} isRequired error={errorOf("percent_out_of_range")}>
									<AmountInput
										kind="rate"
										unit={t("percentUnit")}
										className="w-44"
										max={100}
										value={draft.percentBp === null ? null : draft.percentBp / 100}
										onChange={(percent) => set({ percentBp: percent === null ? null : percent * 100 })}
									/>
								</Field>
							)}
							<div className="flex flex-col gap-2">
								<span className="text-body font-semibold">{t("minSpend")}</span>
								<ChipGroup
									label={t("minSpend")}
									options={[
										{ value: "none", label: t("minSpendNone") },
										{ value: "own", label: t("minSpendOwn") },
									]}
									value={draft.minSpendMinor === 0 ? "none" : "own"}
									onChange={(value) => set({ minSpendMinor: value === "none" ? 0 : null })}
								/>
								{draft.minSpendMinor !== 0 && (
									<Field label={<span className="sr-only">{t("minSpend")}</span>} error={errorOf("min_spend_invalid")}>
										<AmountInput
											kind="amount"
											unit={t("yen")}
											className="w-44"
											value={draft.minSpendMinor}
											onChange={(minSpendMinor) => set({ minSpendMinor: minSpendMinor || null })}
										/>
									</Field>
								)}
								{draft.benefitKind === "item" && premium.total > 0 && (
									<div tabIndex={-1} data-invalid={isOverLimit} aria-live="polite" className="outline-none">
										{isOverLimit ? (
											<Notice tone="danger">
												<p>
													{t("over_premium_limit", {
														limit: money(premium.limit),
														total: money(premium.total),
														minSpend: money(premium.minSpend),
													})}
												</p>
												<Button className="mt-2 self-start" onClick={() => set({ minSpendMinor: premium.minSpend })}>
													{t("raiseMinSpend", { minSpend: money(premium.minSpend) })}
												</Button>
											</Notice>
										) : (
											<p className="text-note text-ink-3">{t("premiumOk", { limit: money(premium.limit) })}</p>
										)}
									</div>
								)}
							</div>
							<div className="flex flex-col gap-2">
								<span className="text-body font-semibold">{t("audience")}</span>
								<ChipGroup
									label={t("audience")}
									options={COUPON_AUDIENCES.map((value) => ({ value, label: t(`audience_${value}`) }))}
									value={draft.audience}
									onChange={(audience) => set({ audience })}
								/>
								{draft.audience === "first_visit" && <p className="text-note text-ink-3">{t("audienceHint")}</p>}
							</div>
							{draft.audience === "all" && (
								<div className="flex flex-col gap-2">
									<span className="text-body font-semibold">{t("reuse")}</span>
									<ChipGroup
										label={t("reuse")}
										options={[...new Set([...REUSE_CHOICES, draft.reuseDays])]
											.sort((a, b) => a - b)
											.map((days) => ({
												value: String(days),
												label:
													days === 0
														? t("reuse_every")
														: days >= ONCE_DAYS
															? t("reuse_once")
															: t("reuse_days", { n: days }),
											}))}
										value={String(draft.reuseDays)}
										onChange={(days) => set({ reuseDays: Number(days) })}
									/>
								</div>
							)}
							<div className="flex flex-col gap-3">
								<Field label={t("from")}>
									<DateField
										value={draft.validFrom}
										today={today}
										onChange={(validFrom) =>
											// 終了日より後にしたら、終了日も動かす
											set({
												validFrom,
												validUntil: validFrom > draft.validUntil ? validFrom : draft.validUntil,
											})
										}
									/>
								</Field>
								{until}
							</div>
							<div className="flex flex-col gap-2 border-t border-line pt-4">
								<span className="text-body font-semibold">{t("preview")}</span>
								<CouponCard
									coupon={{ ...toFields(draft), title: draft.title.trim() || t("name"), currency }}
									className="rounded-m border border-line p-3"
								/>
							</div>
						</>
					)}
				</FormStack>
			</Sheet>
			<ConfirmDialog
				isOpen={isLeaving}
				onClose={() => setIsLeaving(false)}
				onConfirm={onClose}
				title={t("unsavedTitle")}
				body={t("unsavedBody")}
				confirmLabel={t("discard")}
				isDanger
			/>
		</>
	);
}
