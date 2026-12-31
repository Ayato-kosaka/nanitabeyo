import type { RewardOffer } from "@shared/contracts/rewards";
import React from "react";
import { StyleSheet, Text, View, type StyleProp, type ViewStyle } from "react-native";
import type { Palette } from "@/constants/Palette";
import { useThemedStyles } from "@/contexts/ThemeProvider";
import { localeTextProps, withWritingDirection } from "@/features/restaurant/lib/writingDirection";
import { useRewardFormat } from "@/features/rewards/lib/format";
import { useLocale } from "@/hooks/useLocale";
import i18n from "@/lib/i18n";
import { isRtlLocale } from "@/lib/rtlLocales";

/**
 * 太字の見出しと本文の 1 行。幅が足りないときは、本文をまとめて次の行へ送る。
 *
 * 【設計】1 つの文字列にすると、日本語はどの字の間でも改行されるため、「残り」と「12日」が別の行に分かれる。
 */
export function LeadLine({ lead, text, style }: { lead: string; text: string; style?: StyleProp<ViewStyle> }) {
	const styles = useThemedStyles(createStyles);
	const { locale } = useLocale();
	return (
		<View {...withWritingDirection(isRtlLocale(locale) ? "rtl" : "ltr", [styles.lead, style])}>
			<Text {...localeTextProps(locale, [styles.text, styles.target])}>{lead}</Text>
			<Text {...localeTextProps(locale, styles.text)}>{text}</Text>
		</View>
	);
}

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
	style?: StyleProp<ViewStyle>;
}) {
	const styles = useThemedStyles(createStyles);
	const format = useRewardFormat();
	if (!reward) return null;
	return (
		<View style={[styles.line, style]} testID="review-reward-line" accessibilityLiveRegion="polite">
			{hasNoOwnPhoto ? (
				<Text style={styles.text}>{i18n.t("Rewards.noPhoto")}</Text>
			) : (
				<LeadLine lead={i18n.t("Rewards.target")} text={format.summary(reward)} />
			)}
		</View>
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
		line: { paddingHorizontal: 16 },
		lead: { flexDirection: "row", flexWrap: "wrap", columnGap: 13 },
		text: { maxWidth: "100%", fontSize: 13, lineHeight: 20, color: c.textSecondaryStrong },
		splitLine: { flexDirection: "row", flexWrap: "wrap", columnGap: 8 },
		split: { fontSize: 12, lineHeight: 18, color: c.textSecondaryStrong },
		target: { fontWeight: "700", color: c.textPrimaryAlt },
	});
