import type { OutcomeKind, PayoutTerms, PostRewardDetail, RewardShare } from "@shared/contracts/rewards";
import React from "react";
import { ScrollView, StyleSheet } from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import { Section } from "@/components/Section";
import { DataTable, FactRows, PhotoRow, Txt } from "@/features/rewards/components/parts";
import { useRewardFormat } from "@/features/rewards/lib/format";
import { asApiList } from "@/lib/apiList";
import i18n from "@/lib/i18n";

/** 投稿の内訳。応援が複数あるときは、応援ごとに表と日付を並べる */
export function PostRewardDetailView({ detail }: { detail: PostRewardDetail }) {
	const format = useRewardFormat();
	const insets = useSafeAreaInsets();
	const { currency } = detail;
	const shares = asApiList(detail.shares);
	return (
		<ScrollView contentContainerStyle={{ paddingBottom: insets.bottom + 24 }} testID="reward-detail">
			<Section divider>
				<PhotoRow thumbnailUrl={detail.thumbnailUrl} title={detail.dishName}>
					<Txt>{detail.restaurantName}</Txt>
					<Txt tone="note">
						{detail.state === "running"
							? i18n.t("Rewards.summary", { total: i18n.t("Rewards.running"), left: format.left(detail) })
							: format.stateLabel(detail.state)}
					</Txt>
				</PhotoRow>
			</Section>
			{shares.map((share, index) => (
				<Share
					key={share.id}
					share={share}
					currency={currency}
					terms={detail.payoutTerms}
					isLast={index === shares.length - 1}
				/>
			))}
		</ScrollView>
	);
}

function Share({
	share,
	currency,
	terms,
	isLast,
}: {
	share: RewardShare;
	currency: string;
	terms: PayoutTerms;
	isLast: boolean;
}) {
	const format = useRewardFormat();
	const outcomes = asApiList(share.outcomes);
	const points = outcomes.reduce((sum, { count, pointsEach }) => sum + count * pointsEach, 0);
	const isRunning = share.state === "running";
	const isMapOnly = outcomes.length > 0 && outcomes.every(({ kind }) => kind === "map_open");
	const pointsText = (n: number) => i18n.t("Rewards.points", { n });
	const paysOn = share.paysOn
		? format.date(share.paysOn)
		: i18n.t("Rewards.paysOnMinimum", {
				amount: format.money(terms.minPayoutMinor, terms.currency),
				day: terms.payoutDay,
			});
	return (
		<>
			<Section divider>
				<Txt tone="note">{i18n.t(isRunning ? "Rewards.estimate" : "Rewards.confirmedAmount")}</Txt>
				<Txt tone="amount" testID="reward-share-amount">
					{format.money(share.amountMinor, currency)}
				</Txt>
				{share.totalPoints > 0 ? (
					<>
						<Txt style={styles.formula} testID="reward-share-formula">
							{i18n.t("Rewards.formula", {
								pool: format.money(share.poolMinor, currency),
								points: pointsText(points),
								total: pointsText(share.totalPoints),
							})}
						</Txt>
						<Txt tone="note">{i18n.t("Rewards.formulaNote")}</Txt>
					</>
				) : null}
				{isRunning ? <Txt tone="note">{i18n.t("Rewards.estimateNote")}</Txt> : null}
			</Section>
			<Section title={i18n.t("Rewards.outcomes")} divider>
				<DataTable
					testID="reward-share-table"
					head={[i18n.t("Rewards.kind"), i18n.t("Rewards.peopleHead"), i18n.t("Rewards.pointsHead")]}
					rows={outcomes.map(({ kind, count, pointsEach }) => ({
						cells: [outcomeName(kind), i18n.t("Rewards.people", { n: count }), pointsText(count * pointsEach)],
						note: i18n.t("Rewards.pointsEach", { points: pointsText(pointsEach) }),
					}))}
					total={[i18n.t("Rewards.sum"), "", pointsText(points)]}
				/>
				{isMapOnly ? (
					<Txt tone="note" style={styles.tableNote} testID="reward-share-map-only">
						{i18n.t("Rewards.mapOnlyNote")}
					</Txt>
				) : null}
			</Section>
			<Section rows divider={!isLast}>
				<FactRows
					items={[
						{ label: i18n.t("Rewards.endsOn"), value: format.date(share.endsOn) },
						{ label: i18n.t("Rewards.confirmsOn"), value: format.date(share.confirmsOn) },
						{ label: i18n.t("Rewards.paysOn"), value: paysOn },
					]}
				/>
			</Section>
		</>
	);
}

export const outcomeName = (kind: OutcomeKind): string => i18n.t(`Rewards.kind_${kind}`);

const styles = StyleSheet.create({
	formula: { marginTop: 6 },
	tableNote: { marginTop: 10 },
});
