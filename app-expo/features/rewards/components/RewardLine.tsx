import React from "react";
import { StyleSheet, Text, type StyleProp, type TextStyle } from "react-native";
import type { Palette } from "@/constants/Palette";
import { useThemedStyles } from "@/contexts/ThemeProvider";
import { useRestaurantReward } from "@/features/rewards/hooks/useRewards";
import { useRewardFormat } from "@/features/rewards/lib/format";
import i18n from "@/lib/i18n";

/**
 * 食べたを記録の、店名の欄の下に出す 1 行。報酬の無い店舗では何も描かない。
 *
 * @param isPhotoSkipped 写真なしで記録すると決めた後か。写真のない記録は報酬の対象にならない
 */
export function RewardLine({
	restaurantId,
	isPhotoSkipped,
	style,
}: {
	restaurantId: string;
	isPhotoSkipped: boolean;
	style?: StyleProp<TextStyle>;
}) {
	const styles = useThemedStyles(createStyles);
	const format = useRewardFormat();
	const reward = useRestaurantReward(restaurantId);
	if (!reward) return null;
	return (
		<Text style={[styles.line, style]} testID="review-reward-line" accessibilityLiveRegion="polite">
			{isPhotoSkipped ? (
				i18n.t("Rewards.noPhoto")
			) : (
				<>
					<Text style={styles.target}>{i18n.t("Rewards.target")}</Text>
					{`\u2003${format.summary(reward)}`}
				</>
			)}
		</Text>
	);
}

const createStyles = (c: Palette) =>
	StyleSheet.create({
		line: { paddingHorizontal: 16, fontSize: 13, lineHeight: 20, color: c.textSecondaryStrong },
		target: { fontWeight: "700", color: c.textPrimaryAlt },
	});
