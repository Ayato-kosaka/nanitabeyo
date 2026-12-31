import type { MyPostRewards, PayoutTerms, PostReward } from "@shared/contracts/rewards";
import React from "react";
import { StyleSheet, View } from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import { GridList } from "@/components/collapsible-tabs/GridList";
import { EmptyState } from "@/components/EmptyState";
import { LoadingIndicator } from "@/components/LoadingIndicator";
import { Section } from "@/components/Section";
import { BottomAction, Txt } from "@/features/rewards/components/parts";
import { PostRewardTile } from "@/features/rewards/components/PostRewardTile";
import { useRewardFormat } from "@/features/rewards/lib/format";
import { SettingsMenuItem } from "@/features/settings/components/SettingsMenuItem";
import i18n from "@/lib/i18n";

export type RewardsPage = "supports" | "payouts" | "payout-account" | "how";

/** 投稿の報酬。確定した額と振込 → 投稿した店舗への応援 → 自分の投稿 → 振込と計算の行 */
export function MyPostRewardsView({
	rewards,
	posts,
	isLoadingMore,
	onLoadMore,
	onRefresh,
	onOpen,
	onOpenPost,
	onFindStores,
}: {
	rewards: MyPostRewards;
	posts: PostReward[];
	isLoadingMore: boolean;
	onLoadMore: () => void;
	onRefresh: () => void;
	onOpen: (page: RewardsPage) => void;
	onOpenPost: (dishMediaId: string) => void;
	onFindStores: () => void;
}) {
	const format = useRewardFormat();
	const insets = useSafeAreaInsets();
	const { currency, confirmedMinor, nextPayout, payoutTerms, payoutAccount, monthSupportMinor } = rewards;
	const needsAccount = nextPayout !== null && payoutAccount === null;
	const link = (page: RewardsPage, label: string, more: { value?: string; isLast?: boolean } = {}) => (
		<SettingsMenuItem
			label={label}
			onPress={() => onOpen(page)}
			accessibilityRole="link"
			testID={`rewards-open-${page}`}
			{...more}
		/>
	);
	return (
		<View style={styles.screen}>
			<GridList
				data={posts.map((post) => ({ id: post.dishMediaId, post }))}
				renderItem={({ item }) => <PostRewardTile post={item.post} currency={currency} onPress={onOpenPost} />}
				columnWrapperStyle={styles.gridRow}
				onEndReached={onLoadMore}
				onRefresh={onRefresh}
				standalone
				testID="rewards-list"
				ListHeaderComponent={
					<>
						<Section divider>
							<Txt tone="note">{i18n.t("Rewards.confirmed")}</Txt>
							<Txt tone="large" testID="rewards-confirmed">
								{format.money(confirmedMinor, currency)}
							</Txt>
							{nextPayout ? (
								<>
									<Txt tone="strong" style={styles.payout} testID="rewards-next-payout">
										{i18n.t("Rewards.nextPayout", {
											date: format.date(nextPayout.on),
											amount: format.money(nextPayout.amountMinor, currency),
										})}
									</Txt>
									<Txt tone="note" testID="rewards-payout-fee">
										{i18n.t("Rewards.payoutAfterFee", { fee: format.money(nextPayout.feeMinor, currency) })}
									</Txt>
									{needsAccount ? <Txt tone="note">{i18n.t("Rewards.needsAccount")}</Txt> : null}
								</>
							) : (
								<>
									<Txt tone="strong" style={styles.payout} testID="rewards-remaining">
										{i18n.t("Rewards.remaining", {
											amount: format.money(Math.max(0, payoutTerms.minPayoutMinor - confirmedMinor), currency),
										})}
									</Txt>
									<Txt tone="note">{payoutRule(format.money, payoutTerms)}</Txt>
								</>
							)}
						</Section>
						<Section rows divider>
							{link("supports", i18n.t("Rewards.monthSupports"), {
								value: monthSupportMinor > 0 ? format.money(monthSupportMinor, currency) : undefined,
								isLast: true,
							})}
						</Section>
						<Section style={styles.gridTitle}>
							<Txt tone="strong" accessibilityRole="header">
								{i18n.t("Rewards.posts")}
							</Txt>
						</Section>
					</>
				}
				ListEmptyComponent={
					<View style={styles.empty}>
						<EmptyState
							message={i18n.t("Rewards.postsEmpty")}
							description={i18n.t("Rewards.postsEmptyNote")}
							actionLabel={i18n.t("Rewards.findStores")}
							onAction={onFindStores}
							testID="rewards-empty"
						/>
					</View>
				}
				ListFooterComponent={
					<View style={{ paddingBottom: needsAccount ? 0 : insets.bottom }}>
						{/* 自分の投稿の区画の終わり。ほかの区画と同じ罫線を引く */}
						<Section divider style={styles.gridEnd}>
							{isLoadingMore ? <LoadingIndicator size="small" /> : null}
						</Section>
						<Section rows style={styles.links}>
							{link("payouts", i18n.t("Rewards.history"))}
							{link("payout-account", i18n.t("Rewards.account"), {
								value: payoutAccount ? accountName(payoutAccount) : undefined,
							})}
							{link("how", i18n.t("Rewards.how"), { isLast: true })}
						</Section>
					</View>
				}
			/>
			{needsAccount ? (
				<BottomAction
					label={i18n.t("Rewards.registerAccount")}
					onPress={() => onOpen("payout-account")}
					testID="rewards-register-account"
				/>
			) : null}
		</View>
	);
}

/** 確定した報酬の合計が最低額に達した月の、翌月の振込日に振り込むことと、手数料の負担 */
export const payoutRule = (
	money: (amountMinor: number, currency: string) => string,
	{ minPayoutMinor, currency, payoutDay }: PayoutTerms,
): string => i18n.t("Rewards.payoutRule", { amount: money(minPayoutMinor, currency), day: payoutDay });
/** 見本銀行 ••••0123 */
export const accountName = ({ bankName, last4 }: { bankName: string; last4: string }): string =>
	`${bankName} ••••${last4}`;

const styles = StyleSheet.create({
	screen: { flex: 1 },
	payout: { marginTop: 6 },
	gridTitle: { paddingBottom: 8 },
	gridRow: { gap: 1, paddingHorizontal: 16 },
	empty: { paddingVertical: 24 },
	gridEnd: { paddingTop: 16, paddingBottom: 0 },
	links: { paddingBottom: 24 },
});
