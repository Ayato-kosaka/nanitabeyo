import type { SupportForm } from "@shared/contracts/supports";
import React, { useState } from "react";
import { StyleSheet, View } from "react-native";
import { KeyboardAwareForm } from "@/components/KeyboardAwareForm";
import type { Palette } from "@/constants/Palette";
import { useThemedStyles } from "@/contexts/ThemeProvider";
import { bookingFormat } from "@/features/booking/lib/format";
import { Chip, Input } from "@/features/booking/components/parts";
import { SubmitButton } from "@/features/booking/components/SubmitButton";
import { useRewardFormat } from "@/features/rewards/lib/format";
import { BottomArea, DishPhoto, FactRow, Txt } from "@/features/support/components/parts";
import { amountDigits, breakDownSupport, checkSupportAmount } from "@/features/support/lib/amount";
import { useLocale } from "@/hooks/useLocale";
import { asApiList } from "@/lib/apiList";
import i18n from "@/lib/i18n";

const FIELDS = ["amount"] as const;
const percent = (bp: number) => String(bp / 100);

/**
 * 応援額の入力。
 *
 * 内訳とお支払いの合計は、入力のたびに計算し直して表示する。
 * 実際に請求する額はサーバーが計算する（ここでの計算は表示のためだけに使う）。
 */
export function SupportFormView({
	form,
	isBusy,
	onPay,
}: {
	form: SupportForm;
	isBusy: boolean;
	onPay: (amountMinor: number) => void;
}) {
	const styles = useThemedStyles(createStyles);
	const { locale } = useLocale();
	const { money } = useRewardFormat();
	const { date } = bookingFormat(locale);
	const suggested = asApiList(form.suggestedMinor);
	const [digits, setDigits] = useState(String(suggested[0] ?? form.minMinor));
	// 桁区切りを外すのは、最初の入力の後とする。押した時点で外すと選択が解除され、
	// はじめから入っている額の後ろに数字が付いて、桁の違う額になる
	const [isEditing, setIsEditing] = useState(false);

	const yen = (amountMinor: number) => money(amountMinor, form.currency);
	const amountMinor = Number(digits);
	const problem = checkSupportAmount(amountMinor, form);
	const breakdown = breakDownSupport(amountMinor, form);
	const charge = yen(breakdown.chargeMinor);
	// 通貨の記号は、言語ごとの金額の書き方から取り出す（日本語は後ろに «円»、英語は前に «¥»）
	const [before = "", after = ""] = yen(0).split("0");
	const grouped = yen(amountMinor).slice(before.length, after ? -after.length : undefined);

	const problemText =
		problem === "too_small"
			? i18n.t("Support.tooSmall", { amount: yen(form.minMinor) })
			: problem === "too_large"
				? i18n.t("Support.tooLarge", { amount: yen(form.chargeLimitMinor) })
				: null;

	return (
		<KeyboardAwareForm
			fields={FIELDS}
			bottomNode={
				<BottomArea>
					{problemText ? (
						<Txt tone="note" style={styles.problem} accessibilityLiveRegion="polite" testID="support-amount-problem">
							{problemText}
						</Txt>
					) : null}
					<SubmitButton
						label={problem ? i18n.t("Support.pay") : `${i18n.t("Support.pay")}\u2003${charge}`}
						onPress={() => onPay(amountMinor)}
						isBusy={isBusy}
						isDisabled={problem !== null}
						testID="support-pay-button"
					/>
				</BottomArea>
			}>
			{({ recordY, onFocusFactory }) => (
				<>
					{form.photoUrl ? <DishPhoto url={form.photoUrl} style={styles.photo} /> : null}
					<View style={styles.body}>
						<Txt tone="large" style={styles.name} accessibilityRole="header" testID="support-store-name">
							{form.restaurant.name}
						</Txt>

						<View style={styles.field} onLayout={recordY("amount")}>
							<Txt tone="strong">{i18n.t("Support.amount")}</Txt>
							<View style={styles.inputRow}>
								{before ? <Txt style={styles.unit}>{before}</Txt> : null}
								<Input
									value={isEditing || digits === "" ? digits : grouped}
									onChangeText={(text) => {
										setIsEditing(true);
										setDigits(amountDigits(text));
									}}
									onFocus={onFocusFactory("amount")}
									selectTextOnFocus
									onBlur={() => setIsEditing(false)}
									keyboardType="number-pad"
									inputMode="numeric"
									hasError={problem !== null}
									style={styles.input}
									accessibilityLabel={i18n.t("Support.amount")}
									testID="support-amount-input"
								/>
								{after ? <Txt style={styles.unit}>{after}</Txt> : null}
							</View>
							<Txt tone="note">{i18n.t("Support.amountHint", { amount: yen(form.minMinor) })}</Txt>
							<View style={styles.chips} accessibilityRole="radiogroup">
								{suggested.map((minor) => (
									<Chip
										key={minor}
										role="radio"
										label={yen(minor)}
										isSelected={minor === amountMinor}
										onPress={() => setDigits(String(minor))}
										style={styles.chip}
										testID={`support-suggested-${minor}`}
									/>
								))}
							</View>
						</View>

						<View>
							<Txt tone="strong" style={styles.heading} accessibilityRole="header">
								{i18n.t("Support.breakdown")}
							</Txt>
							<FactRow
								label={i18n.t("Support.creators", { percent: percent(form.creatorRateBp) })}
								value={yen(breakdown.creatorsMinor)}
								testID="support-creators"
							/>
							<FactRow
								label={i18n.t("Support.operator", { percent: percent(10_000 - form.creatorRateBp) })}
								value={yen(breakdown.operatorMinor)}
								testID="support-operator"
							/>
							<FactRow
								label={i18n.t("Support.fee", { percent: percent(form.feeRateBp) })}
								value={yen(breakdown.feeMinor)}
								testID="support-fee"
							/>
							<FactRow label={i18n.t("Support.charge")} value={charge} isTotal testID="support-charge" />
							<Txt tone="note">{i18n.t("Support.notToStore")}</Txt>
						</View>

						<View style={styles.period}>
							<Txt tone="strong">{i18n.t("Support.period")}</Txt>
							<Txt testID="support-period">
								{i18n.t("Support.periodValue", { from: date(form.startsOn), to: date(form.endsOn) })}
							</Txt>
						</View>
					</View>
				</>
			)}
		</KeyboardAwareForm>
	);
}

const WIDTH = 640;
const createStyles = (c: Palette) =>
	StyleSheet.create({
		// この画面の写真だけ横長にする（1 枚だけを、店舗の見出しとして使う）
		photo: { width: "100%", maxWidth: WIDTH, alignSelf: "center", height: 176 },
		body: { width: "100%", maxWidth: WIDTH, alignSelf: "center", padding: 16, gap: 20 },
		name: { fontSize: 20, lineHeight: 28 },
		field: { gap: 8 },
		inputRow: { flexDirection: "row", alignItems: "center", gap: 8 },
		// web の入力欄は既定の幅を持つため、0 まで縮められるようにして、後ろの «円» を画面の中に収める
		input: { flex: 1, minWidth: 0, minHeight: 52, fontSize: 22, fontWeight: "700" },
		unit: { fontSize: 17, lineHeight: 24, fontWeight: "700" },
		chips: { flexDirection: "row", gap: 8 },
		chip: { flex: 1, paddingHorizontal: 4 },
		heading: { marginBottom: 4 },
		period: { gap: 4 },
		problem: { color: c.dangerEmphasis },
	});
