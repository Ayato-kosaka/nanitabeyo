import type { OutcomeKind, RewardRules } from "@shared/contracts/rewards";
import React from "react";
import { ScrollView, StyleSheet } from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import { Section } from "@/components/Section";
import { DataTable, Txt } from "@/features/rewards/components/parts";
import { rewardExample } from "@/features/rewards/lib/example";
import { outcomeName, percentOf, useRewardFormat } from "@/features/rewards/lib/format";
import i18n from "@/lib/i18n";

const KINDS: readonly OutcomeKind[] = ["map_open", "reservation", "visit"];

/** 計算の方法。点数の表 1 つと、投稿 2 件の例 1 つ */
export function RewardHowView({ rules }: { rules: RewardRules }) {
	const format = useRewardFormat();
	const insets = useSafeAreaInsets();
	const money = (amountMinor: number) => format.money(amountMinor, rules.currency);
	const points = (n: number) => i18n.t("Rewards.points", { n });
	const people = (n: number) => i18n.t("Rewards.people", { n });
	const percent = percentOf(rules.creatorRateBp);
	const { supportMinor, poolMinor, posts, totalPoints } = rewardExample(rules);
	const first = posts[0]!;
	return (
		<ScrollView contentContainerStyle={{ paddingBottom: insets.bottom + 24 }} testID="reward-how">
			<Section title={i18n.t("Rewards.pointsTitle")} divider>
				<Txt style={styles.lead}>{i18n.t("Rewards.howLead", { percent, days: rules.periodDays })}</Txt>
				<DataTable
					testID="reward-how-points"
					head={[i18n.t("Rewards.kind"), i18n.t("Rewards.withLedger"), i18n.t("Rewards.withoutLedger")]}
					rows={KINDS.map((kind) => ({
						cells: [
							outcomeName(kind),
							points(rules.points[kind]),
							kind === "map_open" ? points(rules.points[kind]) : i18n.t("Rewards.notCounted"),
						],
					}))}
				/>
				<Txt tone="note" style={styles.note}>
					{i18n.t("Rewards.ledgerNote", { percent })}
				</Txt>
				<Txt style={styles.refund} testID="reward-how-refund">
					{i18n.t("Rewards.refundNote")}
				</Txt>
				<Txt style={styles.refund} testID="reward-how-own-support">
					{i18n.t("Rewards.ownSupportNote")}
				</Txt>
			</Section>
			<Section title={i18n.t("Rewards.exampleTitle", { amount: money(supportMinor) })}>
				<Txt style={styles.lead}>{i18n.t("Rewards.exampleLead", { amount: money(poolMinor), percent })}</Txt>
				<DataTable
					testID="reward-how-example"
					head={[
						i18n.t("Rewards.post"),
						i18n.t("Rewards.peopleHead"),
						i18n.t("Rewards.pointsHead"),
						i18n.t("Rewards.reward"),
					]}
					rows={posts.map((post) => ({
						cells: [
							i18n.t("Rewards.postName", { name: post.name }),
							people(post.count),
							points(post.points),
							money(post.amountMinor),
						],
					}))}
					total={[
						i18n.t("Rewards.sum"),
						people(posts.reduce((sum, { count }) => sum + count, 0)),
						points(totalPoints),
						money(poolMinor),
					]}
				/>
				<Txt tone="note" style={styles.note}>
					{i18n.t("Rewards.exampleFormula", {
						name: i18n.t("Rewards.postName", { name: first.name }),
						formula: i18n.t("Rewards.formula", {
							pool: money(poolMinor),
							points: points(first.points),
							total: points(totalPoints),
						}),
						amount: money(first.amountMinor),
					})}
				</Txt>
			</Section>
		</ScrollView>
	);
}

const styles = StyleSheet.create({
	lead: { marginBottom: 16 },
	note: { marginTop: 10 },
	refund: { marginTop: 12 },
});
