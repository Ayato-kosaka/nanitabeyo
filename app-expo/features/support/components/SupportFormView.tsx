import type { SupportForm } from "@shared/contracts/supports";
import React, { useEffect, useRef, useState } from "react";
import { StyleSheet, View, type ScrollView } from "react-native";
import { KeyboardAwareForm } from "@/components/KeyboardAwareForm";
import { Chip, Input } from "@/features/booking/components/parts";
import { BottomAction, DishPhoto, FactRows, Txt } from "@/features/rewards/components/parts";
import { percentOf, useRewardFormat } from "@/features/rewards/lib/format";
import { amountDigits, breakDownSupport, checkSupportAmount } from "@/features/support/lib/amount";
import { asApiList } from "@/lib/apiList";
import i18n from "@/lib/i18n";

const FIELDS = ["amount"] as const;

/**
 * 応援額の入力。
 *
 * 内訳とお支払いの合計は、入力のたびに計算し直して表示する。
 * 実際に請求する額はサーバーが計算する（ここでの計算は表示のためだけに使う）。
 */
export function SupportFormView({
	form,
	isBusy,
	hasFailed = false,
	onChangeAmount,
	onPay,
}: {
	form: SupportForm;
	isBusy: boolean;
	/** 支払いのページを開けなかった。知らせは本文を隠すため、ボタンの上に書く */
	hasFailed?: boolean;
	/** 額が変わった。失敗の文を消す */
	onChangeAmount: () => void;
	onPay: (amountMinor: number) => void;
}) {
	const { money, date } = useRewardFormat();
	const suggested = asApiList(form.suggestedMinor);
	const [digits, setDigits] = useState(String(suggested[0] ?? form.minMinor));
	// 桁区切りを外すのは、最初の入力の後とする。押した時点で外すと選択が解除され、
	// はじめから入っている額の後ろに数字が付いて、桁の違う額になる
	const [isEditing, setIsEditing] = useState(false);
	const changeAmount = (next: string) => {
		if (next === digits) return;
		setDigits(next);
		onChangeAmount();
	};

	// 失敗の文の分だけ本文が狭くなり、最後の «集計の期間» が途中で切れるため、見える位置まで送る
	const scrollRef = useRef<ScrollView>(null);
	useEffect(() => {
		if (hasFailed) scrollRef.current?.scrollToEnd({ animated: true });
	}, [hasFailed]);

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
				: hasFailed
					? i18n.t("Support.payFailed")
					: null;

	return (
		<KeyboardAwareForm
			fields={FIELDS}
			scrollViewRef={scrollRef}
			bottomNode={
				<BottomAction
					label={problem ? i18n.t("Support.pay") : `${i18n.t("Support.pay")}\u2003${charge}`}
					onPress={() => onPay(amountMinor)}
					isBusy={isBusy}
					isDisabled={problem !== null}
					problem={problemText}
					problemTestID={problem ? "support-amount-problem" : "support-pay-failed"}
					testID="support-pay-button"
				/>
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
										changeAmount(amountDigits(text));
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
								{[suggested.slice(0, 2), suggested.slice(2)].map((pair, index) => (
									<View key={index} style={[styles.chipPair, { flex: pair.length }]}>
										{pair.map((minor) => (
											<Chip
												key={minor}
												role="radio"
												label={yen(minor)}
												isOneLine
												isSelected={minor === amountMinor}
												onPress={() => changeAmount(String(minor))}
												style={[styles.chip, minor === amountMinor && styles.chipSelected]}
												testID={`support-suggested-${minor}`}
											/>
										))}
									</View>
								))}
							</View>
						</View>

						<View>
							{/* 受け付けられない額の計算を見せない */}
							{problem === "too_small" ? null : (
								<View testID="support-breakdown">
									<Txt tone="strong" style={styles.heading} accessibilityRole="header">
										{i18n.t("Support.breakdown")}
									</Txt>
									<FactRows
										isCompact
										items={[
											{
												label: i18n.t("Support.creators", { percent: percentOf(form.creatorRateBp) }),
												value: yen(breakdown.creatorsMinor),
												testID: "support-creators",
											},
											{
												label: i18n.t("Support.operator", { percent: percentOf(10_000 - form.creatorRateBp) }),
												value: yen(breakdown.operatorMinor),
												testID: "support-operator",
											},
											{
												label: i18n.t("Support.fee", { percent: percentOf(form.feeRateBp) }),
												value: yen(breakdown.feeMinor),
												testID: "support-fee",
											},
											{ label: i18n.t("Support.charge"), value: charge, isTotal: true, testID: "support-charge" },
										]}
									/>
								</View>
							)}
							<Txt>{i18n.t("Support.notToStore")}</Txt>
							<Txt testID="support-refund-rule">{i18n.t("Support.refundRule")}</Txt>
							<View style={styles.period}>
								<FactRows
									isCompact
									items={[
										{
											label: i18n.t("Support.period"),
											value: i18n.t("Support.periodValue", { from: date(form.startsOn), to: date(form.endsOn) }),
											testID: "support-period",
										},
									]}
								/>
							</View>
						</View>
					</View>
				</>
			)}
		</KeyboardAwareForm>
	);
}

const WIDTH = 640;
const styles = StyleSheet.create({
	// この画面の写真だけ横長にする（1 枚だけを、店舗の見出しとして使う）
	photo: { width: "100%", maxWidth: WIDTH, alignSelf: "center", height: 176 },
	body: { width: "100%", maxWidth: WIDTH, alignSelf: "center", padding: 16, gap: 20 },
	name: { fontSize: 20, lineHeight: 28 },
	field: { gap: 8 },
	inputRow: { flexDirection: "row", alignItems: "center", gap: 8 },
	// web の入力欄は既定の幅を持つため、0 まで縮められるようにして、後ろの «円» を画面の中に収める
	input: { flex: 1, minWidth: 0, minHeight: 52, fontSize: 22, fontWeight: "700" },
	unit: { fontSize: 17, lineHeight: 24, fontWeight: "700" },
	// 1 行に並べる。額が収まらない言語では、2 つずつ 2 行に分ける。minWidth の auto は、この画面を表示する web で効く
	chips: { flexDirection: "row", flexWrap: "wrap", gap: 8 },
	chipPair: { minWidth: "auto", flexDirection: "row", gap: 8 },
	chip: { flex: 1, minWidth: "auto", paddingHorizontal: 4 },
	// 枠線が 1 太くなった分だけ中を詰め、選んでも枠の幅を変えない
	chipSelected: { paddingHorizontal: 3 },
	heading: { marginBottom: 4 },
	period: { marginTop: 8 },
});
