import type { PostCampaignInput, RestaurantCampaign } from "@shared/contracts/ads";
import React, { useMemo, useState } from "react";
import { StyleSheet, Text, View } from "react-native";
import type { Palette } from "@/constants/Palette";
import { useAuth } from "@/contexts/AuthProvider";
import { useThemedStyles } from "@/contexts/ThemeProvider";
import { useLoad } from "@/features/booking/hooks/useLoad";
import { useRewardsApi } from "@/features/rewards/hooks/useRewardsApi";
import { SettingsToggleItem } from "@/features/settings/components/SettingsToggleItem";
import { isGuestUser } from "@/lib/authGuest";
import i18n from "@/lib/i18n";

export type PostDisclosureInput = { campaign?: PostCampaignInput; isSponsored?: boolean };

/**
 * 新しい写真・動画を投稿するときの、募集への参加と自己申告。
 *
 * 【設計】案内を見ないまま PR と表示されることが無いよう、募集の id は、この画面に案内を出した投稿だけが送る。
 */
export function usePostDisclosure(restaurantId: string | undefined, isNewPost: boolean) {
	const { user } = useAuth();
	const api = useRewardsApi();
	const isReady = isNewPost && restaurantId !== undefined && user !== null && !isGuestUser(user);
	// 読めないときは案内を出さず、通常の投稿として扱う
	const { data } = useLoad(isReady ? `campaign:${restaurantId}` : null, (signal) =>
		api.ofRestaurant(restaurantId!, signal),
	);
	const [isOptedOut, setIsOptedOut] = useState(false);
	const [isSponsored, setIsSponsored] = useState(false);
	const offer = isReady ? data : null;
	const canEarn = offer?.campaign != null && offer.account === "active";
	const campaignId = canEarn ? offer.campaign!.id : null;
	const input = useMemo<PostDisclosureInput>(
		() => ({
			...(campaignId && { campaign: { id: campaignId, isOptedOut } }),
			...(isSponsored && { isSponsored }),
		}),
		[campaignId, isOptedOut, isSponsored],
	);
	return { offer, canEarn, isOptedOut, setIsOptedOut, isSponsored, setIsSponsored, input };
}

export function PostDisclosureFields({
	offer,
	canEarn,
	isOptedOut,
	setIsOptedOut,
	isSponsored,
	setIsSponsored,
}: Omit<ReturnType<typeof usePostDisclosure>, "input"> & { offer: RestaurantCampaign | null }) {
	const styles = useThemedStyles(createStyles);
	const campaign = offer?.campaign;
	return (
		<View style={styles.fields} testID="post-disclosure">
			{campaign ? (
				<View style={styles.card} testID="post-campaign">
					<Text style={styles.title} accessibilityRole="header">
						{i18n.t("Rewards.joinTitle")}
					</Text>
					{campaign.message ? <Text style={styles.message}>{campaign.message}</Text> : null}
					{campaign.focusItems.length > 0 ? (
						<Text style={styles.body}>
							{i18n.t("Rewards.joinFocus", { items: campaign.focusItems.join(i18n.t("Booking.listSeparator")) })}
						</Text>
					) : null}
					<Text style={styles.body}>{i18n.t(canEarn ? "Rewards.joinBody" : "Rewards.joinUnregistered")}</Text>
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
				</View>
			) : null}
			<SettingsToggleItem
				label={i18n.t("Rewards.declare")}
				description={i18n.t("Rewards.declareNote")}
				value={isSponsored}
				onValueChange={setIsSponsored}
				isLast
				testID="post-sponsored-toggle"
			/>
		</View>
	);
}

const createStyles = (c: Palette) =>
	StyleSheet.create({
		fields: { gap: 8 },
		card: { gap: 6, padding: 14, borderRadius: 12, borderWidth: 1, borderColor: c.borderNeutral },
		title: { fontSize: 15, lineHeight: 22, fontWeight: "700", color: c.textPrimaryAlt },
		message: { fontSize: 14, lineHeight: 21, color: c.textPrimaryAlt },
		body: { fontSize: 13, lineHeight: 20, color: c.textSecondary },
	});
