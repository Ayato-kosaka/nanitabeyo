import type { OutcomeKind } from "@shared/contracts/rewards";
import type { SupportCount, SupportResult } from "@shared/contracts/supports";
import { CircleCheck } from "lucide-react-native";
import React from "react";
import { ScrollView, StyleSheet, View } from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import { ImageCardGrid } from "@/components/ImageCardGrid";
import { Section } from "@/components/Section";
import { useAppTheme } from "@/contexts/ThemeProvider";
import { BottomAction, DataTable, FactRows, StoreRow, Txt } from "@/features/rewards/components/parts";
import { outcomeName, useRewardFormat, type RewardFormat } from "@/features/rewards/lib/format";
import { supportState } from "@/features/support/components/SupportsView";
import { countedDays, supportDays } from "@/features/support/lib/period";
import { asApiList } from "@/lib/apiList";
import i18n from "@/lib/i18n";

/** 2026年12月30日(水)〜1月28日(木) */
const periodOf = ({ startsOn, endsOn }: Pick<SupportResult, "startsOn" | "endsOn">, { date }: RewardFormat): string =>
	i18n.t("Support.periodValue", { from: date(startsOn), to: date(endsOn) });

/** 支払いのページから戻った直後。期間と、次に確認する場所を示す */
export function SupportPaidView({ result, onSeeResult }: { result: SupportResult; onSeeResult: () => void }) {
	const { colors } = useAppTheme();
	const format = useRewardFormat();
	return (
		<View style={styles.screen} testID="support-paid">
			<ScrollView style={styles.screen} contentContainerStyle={styles.paid}>
				<View style={styles.paidHead}>
					<CircleCheck size={40} color={colors.success} />
					<Txt tone="large" style={styles.paidTitle} accessibilityRole="header">
						{i18n.t("Support.paidTitle")}
					</Txt>
				</View>
				<StoreRow
					thumbnailUrl={result.thumbnailUrl}
					name={result.restaurant.name}
					lines={[format.support(result.amountMinor, result.currency)]}
					hasDivider={false}
					testID="support-store"
				/>
				<View style={styles.padded}>
					<View>
						<FactRows
							isCompact
							items={[
								{
									label: i18n.t("Support.charge"),
									value: format.money(result.chargeMinor, result.currency),
									testID: "support-charge",
								},
								{ label: i18n.t("Support.period"), value: periodOf(result, format), testID: "support-period" },
							]}
						/>
					</View>
					<Txt style={styles.next} testID="support-refund-rule">
						{i18n.t("Support.refundRule")}
					</Txt>
					<Txt style={styles.next}>{i18n.t("Support.next")}</Txt>
				</View>
			</ScrollView>
			<BottomAction label={i18n.t("Support.seeResult")} onPress={onSeeResult} testID="support-see-result" />
		</View>
	);
}

/** 応援の結果 */
export function SupportResultView({ result, onOpenStore }: { result: SupportResult; onOpenStore: () => void }) {
	const insets = useSafeAreaInsets();
	const format = useRewardFormat();
	const { distribution, refund } = result;
	const posts = asApiList(result.posts).flatMap(({ dishMediaId, dishName, thumbnailUrl }) =>
		thumbnailUrl ? [{ id: dishMediaId, imageUrl: thumbnailUrl, title: dishName }] : [],
	);

	const hasPosts = result.newPostCount > 0;
	const outcome = refund
		? {
				text: i18n.t(hasPosts ? "Support.refundedNoCount" : "Support.refunded", {
					amount: format.money(refund.totalMinor, result.currency),
				}),
				on: `${i18n.t("Support.refundedOn")}\u2003${format.date(refund.on)}`,
			}
		: distribution
			? {
					text: i18n.t("Support.distributed", {
						n: distribution.people,
						amount: format.money(distribution.totalMinor, result.currency),
					}),
					on: `${i18n.t("Support.distributedOn")}\u2003${format.date(distribution.on)}`,
				}
			: null;

	return (
		<ScrollView
			style={styles.screen}
			contentContainerStyle={{ paddingBottom: insets.bottom + 24 }}
			testID={`support-result-${result.status}`}>
			<StoreRow
				thumbnailUrl={result.thumbnailUrl}
				name={result.restaurant.name}
				lines={[
					format.support(result.amountMinor, result.currency),
					`${i18n.t("Support.charge")} ${format.money(result.chargeMinor, result.currency)}`,
				]}
				onPress={onOpenStore}
				testID="support-store"
			/>
			<Section divider>
				{outcome ? (
					<>
						<Txt style={styles.outcome} accessibilityRole="header" testID="support-outcome">
							{outcome.text}
						</Txt>
						<Txt tone="note">{outcome.on}</Txt>
					</>
				) : (
					<Txt tone="large" testID="support-left">
						{supportState(result, format)}
					</Txt>
				)}
				<Txt tone="note" style={outcome ? styles.periodAfterOutcome : undefined} testID="support-period">
					{`${i18n.t("Support.period")}\u2003${periodOf(result, format)}`}
				</Txt>
				{outcome ? null : (
					<Txt style={styles.rule} testID="support-refund-rule">
						{i18n.t("Support.refundRule")}
					</Txt>
				)}
			</Section>

			{/* 投稿が無かった返金では、0 の並ぶ表を出さない */}
			{refund && !hasPosts ? null : (
				<>
					<Counts result={result} />
					<Section style={styles.heading}>
						<Txt tone="strong" accessibilityRole="header">
							{i18n.t("Support.posts")}
						</Txt>
						<Txt tone="strong" testID="support-post-count">
							{i18n.t("Support.postCount", { n: result.newPostCount })}
						</Txt>
					</Section>
					{posts.length > 0 ? <ImageCardGrid data={posts} testID="support-posts" /> : null}
				</>
			)}
		</ScrollView>
	);
}

/** 地図を開いた人・予約した人・来店した人の数。応援の前の同じ日数と並べる */
function Counts({ result }: { result: SupportResult }) {
	const { mapOpen, reservation, visit } = result.counts;
	const people = (n: number) => i18n.t("Rewards.people", { n });
	const row = (kind: OutcomeKind, count: SupportCount | null) =>
		// 予約台帳を使っていない店舗は、予約と来店の数が分からないため、行を出さない
		count ? [{ cells: [outcomeName(kind), people(count.now), people(count.before)] }] : [];
	return (
		<Section divider>
			<DataTable
				testID="support-counts"
				head={[
					"",
					i18n.t("Support.nowDays", { n: countedDays(result) }),
					i18n.t("Support.beforeDays", { n: supportDays(result) }),
				]}
				rows={[...row("map_open", mapOpen), ...row("reservation", reservation), ...row("visit", visit)]}
				mainColumn={1}
			/>
		</Section>
	);
}

const styles = StyleSheet.create({
	screen: { flex: 1 },
	outcome: { fontSize: 17, lineHeight: 25, fontWeight: "700" },
	periodAfterOutcome: { marginTop: 8 },
	rule: { marginTop: 8 },
	heading: { flexDirection: "row", alignItems: "baseline", justifyContent: "space-between", gap: 12 },
	paid: { paddingBottom: 24 },
	paidHead: { alignItems: "center", gap: 12, paddingTop: 32, paddingBottom: 20 },
	paidTitle: { textAlign: "center" },
	padded: { paddingHorizontal: 16, paddingTop: 4, gap: 12 },
	next: { lineHeight: 22 },
});
