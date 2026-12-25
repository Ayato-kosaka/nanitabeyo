import type { PostCampaignInput, RestaurantCampaign } from "@shared/contracts/ads";
import { SPONSOR_KINDS, type SponsorKind } from "@shared/domain/ads/disclosure";
import React, { useMemo, useState } from "react";
import { StyleSheet, Text, View } from "react-native";
import type { Palette } from "@/constants/Palette";
import { useAuth } from "@/contexts/AuthProvider";
import { useThemedStyles } from "@/contexts/ThemeProvider";
import { Chip } from "@/features/booking/components/parts";
import { useBookingFormat } from "@/features/booking/lib/format";
import { useLoad } from "@/features/booking/hooks/useLoad";
import { useRewardsApi } from "@/features/rewards/hooks/useRewardsApi";
import { SettingsToggleItem } from "@/features/settings/components/SettingsToggleItem";
import { isGuestUser } from "@/lib/authGuest";
import i18n from "@/lib/i18n";

export type PostDisclosureInput = { campaign?: PostCampaignInput; sponsorKinds?: SponsorKind[] };

/**
 * 新しい写真・動画を投稿するときの、募集への参加と自己申告。
 *
 * 【設計】案内を見ないまま参加することが無いよう、募集の id は、この画面に案内を出した投稿だけが送る。
 * 案内は、撮影・選択の前から表示する（`canPost`）。送るのは、新しい写真・動画がある投稿だけ（`isNewPost`）。
 */
export function usePostDisclosure(
	restaurantId: string | undefined,
	{ canPost, isNewPost }: { canPost: boolean; isNewPost: boolean },
) {
	const { user } = useAuth();
	const api = useRewardsApi();
	const isReady = canPost && restaurantId !== undefined && user !== null && !isGuestUser(user);
	// 読めないときは案内を出さず、通常の投稿として扱う
	const { data } = useLoad(isReady ? `campaign:${restaurantId}` : null, (signal) =>
		api.ofRestaurant(restaurantId!, signal),
	);
	const [isOptedOut, setIsOptedOut] = useState(false);
	const [sponsorKinds, setSponsorKinds] = useState<SponsorKind[]>([]);
	const offer = isReady ? data : null;
	const canEarn = offer?.campaign != null && offer.account === "active" && !offer.isStoreMember;
	const campaignId = canEarn ? offer.campaign!.id : null;
	const input = useMemo<PostDisclosureInput>(
		() =>
			isNewPost
				? {
						...(campaignId && { campaign: { id: campaignId, isOptedOut } }),
						...(sponsorKinds.length > 0 && { sponsorKinds }),
					}
				: {},
		[isNewPost, campaignId, isOptedOut, sponsorKinds],
	);
	return { offer, canEarn, isOptedOut, setIsOptedOut, sponsorKinds, setSponsorKinds, input };
}

const noteOf = ({ account, isStoreMember }: RestaurantCampaign) => {
	if (isStoreMember) return "joinMember";
	return account === "active" ? "joinBody" : "joinUnregistered";
};

/** 店舗を選んだ後、撮影の前に表示する案内。募集中の店舗であることと、店舗の広告原資の総額を示す */
export function PostCampaignNotice({ offer }: { offer: RestaurantCampaign | null }) {
	const styles = useThemedStyles(createStyles);
	const format = useBookingFormat();
	const campaign = offer?.campaign;
	if (!campaign) {
		// 受け付けの停止中も投稿に «PR» と表示されるので、投稿する前に知らせる
		return offer?.isSponsored ? (
			<View style={styles.card} testID="post-campaign-paused">
				<Text style={styles.title} accessibilityRole="header">
					{i18n.t("Rewards.joinPausedTitle")}
				</Text>
				<Text style={styles.body}>{i18n.t("Rewards.joinPaused")}</Text>
			</View>
		) : null;
	}
	return (
		<View style={styles.card} testID="post-campaign">
			<Text style={styles.title} accessibilityRole="header">
				{i18n.t("Rewards.joinTitle")}
			</Text>
			<Text style={styles.budget} testID="post-campaign-budget">
				{i18n.t("Rewards.budget", {
					amount: format.money(campaign.budgetMinor, campaign.currency),
					date: format.date(campaign.endsOn),
				})}
			</Text>
			{campaign.message ? <Text style={styles.message}>{campaign.message}</Text> : null}
			{campaign.focusItems.length > 0 ? (
				<Text style={styles.body}>
					{i18n.t("Rewards.joinFocus", { items: campaign.focusItems.join(i18n.t("Booking.listSeparator")) })}
				</Text>
			) : null}
			<Text style={styles.body}>{i18n.t(`Rewards.${noteOf(offer)}`)}</Text>
			<Text style={styles.note}>{i18n.t("Rewards.budgetNote")}</Text>
		</View>
	);
}

/** 投稿の直前に確認する、報酬の受け取りの選択と、金銭・無償の提供・招待・依頼の申告 */
export function PostDisclosureFields({
	canEarn,
	isOptedOut,
	setIsOptedOut,
	sponsorKinds,
	setSponsorKinds,
}: Omit<ReturnType<typeof usePostDisclosure>, "input" | "offer">) {
	const styles = useThemedStyles(createStyles);
	return (
		<View style={styles.fields} testID="post-disclosure">
			{canEarn ? (
				<SettingsToggleItem
					label={i18n.t("Rewards.joinToggle")}
					description={isOptedOut ? i18n.t("Rewards.joinOff") : undefined}
					value={!isOptedOut}
					onValueChange={(isOn) => setIsOptedOut(!isOn)}
					isLast
					testID="post-campaign-toggle"
				/>
			) : null}
			<Text style={styles.title}>{i18n.t("Rewards.declare")}</Text>
			<Text style={styles.body}>{i18n.t("Rewards.declareNote")}</Text>
			<View style={styles.kinds}>
				{SPONSOR_KINDS.map((kind) => (
					<Chip
						key={kind}
						role="checkbox"
						label={i18n.t(`Rewards.sponsorKind.${kind}`)}
						isSelected={sponsorKinds.includes(kind)}
						onPress={() =>
							setSponsorKinds((kinds) =>
								kinds.includes(kind) ? kinds.filter((item) => item !== kind) : [...kinds, kind],
							)
						}
						testID={`post-sponsor-${kind}`}
					/>
				))}
			</View>
		</View>
	);
}

const createStyles = (c: Palette) =>
	StyleSheet.create({
		fields: { gap: 8 },
		kinds: { flexDirection: "row", flexWrap: "wrap", gap: 8 },
		card: { gap: 6, padding: 14, borderRadius: 12, borderWidth: 1, borderColor: c.borderNeutral },
		title: { fontSize: 15, lineHeight: 22, fontWeight: "700", color: c.textPrimaryAlt },
		message: { fontSize: 14, lineHeight: 21, color: c.textPrimaryAlt },
		budget: { fontSize: 15, lineHeight: 22, fontWeight: "600", color: c.textPrimaryAlt },
		body: { fontSize: 13, lineHeight: 20, color: c.textSecondary },
		note: { fontSize: 12, lineHeight: 18, color: c.textSecondary },
	});
