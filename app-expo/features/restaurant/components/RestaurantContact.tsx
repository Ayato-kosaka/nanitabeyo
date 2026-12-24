import React from "react";
import { StyleSheet, View } from "react-native";
import { ExternalLink, Phone } from "lucide-react-native";
import { RestaurantActionButton } from "@/features/restaurant/components/RestaurantActionButton";
import { RestaurantSection } from "@/features/restaurant/components/RestaurantSection";
import i18n from "@/lib/i18n";
import type { GetRestaurantProfileResponse, RestaurantProfileLinkKind } from "@shared/api/v1/res";

/** サービスの名前は固有名詞なので、どの言語でもこのまま出す */
const SOCIAL_NAMES: Record<RestaurantProfileLinkKind, string> = {
	instagram: "Instagram",
	x: "X",
	tiktok: "TikTok",
	facebook: "Facebook",
};

type Props = {
	restaurantName: string;
	profile: GetRestaurantProfileResponse | null;
	onCall: () => void;
	onOpenLink: (link: GetRestaurantProfileResponse["links"][number]) => void;
};

/** #2194 電話と SNS。どちらも持たない店では区画ごと出さない */
export function RestaurantContact({ restaurantName, profile, onCall, onOpenLink }: Props) {
	const phone = profile?.phone ?? null;
	const links = profile?.links ?? [];
	if (!phone && links.length === 0) return null;

	return (
		<RestaurantSection title={i18n.t("Restaurant.detail.contact.title")} testID="restaurant-detail-contact">
			<View style={styles.actions}>
				{phone ? (
					<RestaurantActionButton
						label={phone.display}
						icon={Phone}
						onPress={onCall}
						accessibilityLabel={i18n.t("Restaurant.detail.contact.callNumber", { number: phone.display })}
						testID="restaurant-detail-phone"
					/>
				) : null}
				{links.map((link) => (
					<RestaurantActionButton
						key={link.kind}
						label={SOCIAL_NAMES[link.kind]}
						icon={ExternalLink}
						onPress={() => onOpenLink(link)}
						accessibilityRole="link"
						accessibilityLabel={i18n.t("Restaurant.detail.contact.openSocial", {
							name: restaurantName,
							service: SOCIAL_NAMES[link.kind],
						})}
						testID={`restaurant-detail-social-${link.kind}`}
					/>
				))}
			</View>
		</RestaurantSection>
	);
}

const styles = StyleSheet.create({
	actions: { flexDirection: "row", flexWrap: "wrap", gap: 8 },
});
