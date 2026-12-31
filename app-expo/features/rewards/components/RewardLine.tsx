import type { RewardOffer } from "@shared/contracts/rewards";
import React from "react";
import { StyleSheet, Text, View, type StyleProp, type TextStyle } from "react-native";
import type { Palette } from "@/constants/Palette";
import { useThemedStyles } from "@/contexts/ThemeProvider";
import { useRewardFormat } from "@/features/rewards/lib/format";
import i18n from "@/lib/i18n";

/**
 * 食べたを記録の、店名の欄の下に出す 1 行。報酬の無い店舗では何も描かない。
 *
 * @param hasNoOwnPhoto 自分の写真・動画を使わないと決めた後か（写真なし、ほかの人の写真）。その記録は報酬の対象にならない
 */
export function RewardLine({
	reward,
	hasNoOwnPhoto,
	style,
}: {
	reward: RewardOffer | null;
	hasNoOwnPhoto: boolean;
	style?: StyleProp<TextStyle>;
}) {
	const styles = useThemedStyles(createStyles);
	const format = useRewardFormat();
	if (!reward) return null;
	return (
		<Text style={[styles.line, style]} testID="review-reward-line" accessibilityLiveRegion="polite">
			{hasNoOwnPhoto ? (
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

/** 店舗を選ぶ画面の、店名の下に出す 1 行。幅が足りないときは、残りの日数を次の行へ送る。報酬の無い店舗では何も描かない */
export function RewardSplitLine({ reward }: { reward: RewardOffer | undefined }) {
	const styles = useThemedStyles(createStyles);
	const format = useRewardFormat();
	return reward ? (
		<View style={styles.splitLine} testID="reward-split-line">
			<Text style={styles.split}>{format.rewardSplit(reward)}</Text>
			<Text style={styles.split}>{format.left(reward)}</Text>
		</View>
	) : null;
}

/** 記録の完了の文。報酬の対象の投稿には、報酬の状況を確認できる場所を添える */
export const withRewardNotice = (message: string, isRewarded: boolean): string =>
	isRewarded ? `${message}\n${i18n.t("Rewards.recorded")}` : message;

const createStyles = (c: Palette) =>
	StyleSheet.create({
		line: { paddingHorizontal: 16, fontSize: 13, lineHeight: 20, color: c.textSecondaryStrong },
		splitLine: { flexDirection: "row", flexWrap: "wrap", columnGap: 8 },
		split: { fontSize: 12, lineHeight: 18, color: c.textSecondaryStrong },
		target: { fontWeight: "700", color: c.textPrimaryAlt },
	});
