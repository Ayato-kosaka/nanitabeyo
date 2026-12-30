import type { SupportCount, SupportResult } from "@shared/contracts/supports";
import { ChevronRight, CircleCheck } from "lucide-react-native";
import React from "react";
import { Pressable, ScrollView, StyleSheet, View } from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import { ImageCardGrid } from "@/components/ImageCardGrid";
import type { Palette } from "@/constants/Palette";
import { useAppTheme, useThemedStyles } from "@/contexts/ThemeProvider";
import { bookingFormat } from "@/features/booking/lib/format";
import { SubmitButton } from "@/features/booking/components/SubmitButton";
import { useRewardFormat } from "@/features/rewards/lib/format";
import { BottomArea, FactRow, StoreRow, Txt } from "@/features/support/components/parts";
import { supportState } from "@/features/support/components/SupportsView";
import { countedDays, supportDays } from "@/features/support/lib/period";
import { useLocale } from "@/hooks/useLocale";
import { asApiList } from "@/lib/apiList";
import i18n from "@/lib/i18n";

/** 2026年12月30日(水)〜1月28日(木) */
function usePeriod({ startsOn, endsOn }: Pick<SupportResult, "startsOn" | "endsOn">): string {
	const { date } = bookingFormat(useLocale().locale);
	return i18n.t("Support.periodValue", { from: date(startsOn), to: date(endsOn) });
}

/** 店舗と応援額の行。押すと店舗詳細を開く */
function SupportedStore({ result, onOpen }: { result: SupportResult; onOpen?: () => void }) {
	const styles = useThemedStyles(createStyles);
	const { colors } = useAppTheme();
	const { money } = useRewardFormat();
	const amount = i18n.t("Support.supported", { amount: money(result.amountMinor, result.currency) });
	const row = (
		<StoreRow photoUrl={result.photoUrl} name={result.restaurant.name}>
			<Txt>{amount}</Txt>
		</StoreRow>
	);
	if (!onOpen) return <View style={styles.store}>{row}</View>;
	return (
		<Pressable
			onPress={onOpen}
			accessibilityRole="link"
			accessibilityLabel={`${result.restaurant.name} ${amount}`}
			style={({ pressed }) => [styles.store, styles.divided, pressed && styles.pressed]}
			testID="support-store">
			{row}
			<ChevronRight size={20} color={colors.textTertiary} />
		</Pressable>
	);
}

/** 支払いのページから戻った直後。期間と、次に確認する場所を示す */
export function SupportPaidView({ result, onSeeResult }: { result: SupportResult; onSeeResult: () => void }) {
	const styles = useThemedStyles(createStyles);
	const { colors } = useAppTheme();
	const period = usePeriod(result);
	return (
		<View style={styles.screen} testID="support-paid">
			<ScrollView style={styles.screen} contentContainerStyle={styles.paid}>
				<View style={styles.paidHead}>
					<CircleCheck size={40} color={colors.success} />
					<Txt tone="large" style={styles.paidTitle} accessibilityRole="header">
						{i18n.t("Support.paidTitle")}
					</Txt>
				</View>
				<SupportedStore result={result} />
				<View style={styles.padded}>
					<FactRow label={i18n.t("Support.period")} value={period} testID="support-period" />
					<Txt style={styles.next}>{i18n.t("Support.next")}</Txt>
				</View>
			</ScrollView>
			<BottomArea>
				<SubmitButton label={i18n.t("Support.seeResult")} onPress={onSeeResult} testID="support-see-result" />
			</BottomArea>
		</View>
	);
}

/** 応援の結果 */
export function SupportResultView({ result, onOpenStore }: { result: SupportResult; onOpenStore: () => void }) {
	const styles = useThemedStyles(createStyles);
	const insets = useSafeAreaInsets();
	const { locale } = useLocale();
	const { date } = bookingFormat(locale);
	const format = useRewardFormat();
	const period = usePeriod(result);
	const { distribution, refund } = result;
	const posts = asApiList(result.posts).flatMap(({ dishMediaId, dishName, thumbnailUrl }) =>
		thumbnailUrl ? [{ id: dishMediaId, imageUrl: thumbnailUrl, title: dishName }] : [],
	);

	const outcome = refund
		? { text: i18n.t("Support.refunded", { amount: format.money(refund.totalMinor, result.currency) }), on: refund.on }
		: distribution
			? {
					text: i18n.t("Support.distributed", {
						n: distribution.people,
						amount: format.money(distribution.totalMinor, result.currency),
					}),
					on: distribution.on,
				}
			: null;

	return (
		<ScrollView
			style={styles.screen}
			contentContainerStyle={{ paddingBottom: insets.bottom + 24 }}
			testID={`support-result-${result.status}`}>
			<SupportedStore result={result} onOpen={onOpenStore} />
			<View style={[styles.section, styles.divided]}>
				{outcome ? (
					<>
						<Txt style={styles.outcome} accessibilityRole="header" testID="support-outcome">
							{outcome.text}
						</Txt>
						<Txt tone="note">{date(outcome.on)}</Txt>
					</>
				) : (
					<Txt tone="large" testID="support-left">
						{supportState(result, format)}
					</Txt>
				)}
				<Txt tone="note" style={outcome ? styles.periodAfterOutcome : undefined} testID="support-period">
					{`${i18n.t("Support.period")}\u2003${period}`}
				</Txt>
			</View>

			{refund ? null : (
				<>
					<Counts result={result} />
					<View style={styles.section}>
						<View style={styles.heading}>
							<Txt tone="strong" accessibilityRole="header">
								{i18n.t("Support.posts")}
							</Txt>
							<Txt tone="strong" testID="support-post-count">
								{i18n.t("Support.postCount", { n: result.newPostCount })}
							</Txt>
						</View>
					</View>
					{posts.length > 0 ? <ImageCardGrid data={posts} testID="support-posts" /> : null}
				</>
			)}
		</ScrollView>
	);
}

/** 地図を開いた人・予約・来店の数。応援の前の同じ日数と並べる */
function Counts({ result }: { result: SupportResult }) {
	const styles = useThemedStyles(createStyles);
	const { mapOpen, reservation, visit } = result.counts;
	const rows: { label: string; count: SupportCount | null }[] = [
		{ label: i18n.t("Support.mapOpen"), count: mapOpen },
		// 予約台帳を使っていない店舗は、予約と来店の数が分からないため、行を出さない
		{ label: i18n.t("Support.reservation"), count: reservation },
		{ label: i18n.t("Support.visit"), count: visit },
	];
	const people = (n: number) => i18n.t("Support.people", { n });
	const now = i18n.t("Support.nowDays", { n: countedDays(result) });
	const before = i18n.t("Support.beforeDays", { n: supportDays(result) });
	return (
		<View style={[styles.section, styles.divided]} testID="support-counts">
			<View style={styles.line}>
				<Txt tone="note" style={styles.cellName} />
				<Txt tone="note" isEnd style={styles.cell}>
					{now}
				</Txt>
				<Txt tone="note" isEnd style={styles.cell}>
					{before}
				</Txt>
			</View>
			{rows.map(({ label, count }) =>
				count ? (
					<View
						key={label}
						style={[styles.line, styles.lineBody]}
						accessible
						accessibilityLabel={`${label} ${now} ${people(count.now)} ${before} ${people(count.before)}`}>
						<Txt style={styles.cellName}>{label}</Txt>
						<Txt tone="strong" isEnd style={styles.cell}>
							{people(count.now)}
						</Txt>
						<Txt isEnd style={styles.cell}>
							{people(count.before)}
						</Txt>
					</View>
				) : null,
			)}
		</View>
	);
}

const createStyles = (c: Palette) =>
	StyleSheet.create({
		screen: { flex: 1 },
		store: { flexDirection: "row", alignItems: "center", gap: 8, paddingHorizontal: 16, paddingVertical: 12 },
		divided: { borderBottomWidth: 1, borderBottomColor: c.borderMuted },
		pressed: { opacity: 0.6 },
		section: { paddingHorizontal: 16, paddingVertical: 16 },
		outcome: { fontSize: 17, lineHeight: 25, fontWeight: "700" },
		periodAfterOutcome: { marginTop: 8 },
		heading: { flexDirection: "row", alignItems: "baseline", justifyContent: "space-between", gap: 12 },
		line: { flexDirection: "row", alignItems: "center", gap: 8 },
		lineBody: { minHeight: 40 },
		cellName: { flex: 1.3 },
		cell: { flex: 1 },
		paid: { paddingBottom: 24 },
		paidHead: { alignItems: "center", gap: 12, paddingTop: 32, paddingBottom: 20 },
		paidTitle: { textAlign: "center" },
		padded: { paddingHorizontal: 16, paddingTop: 4, gap: 12 },
		next: { lineHeight: 22 },
	});
