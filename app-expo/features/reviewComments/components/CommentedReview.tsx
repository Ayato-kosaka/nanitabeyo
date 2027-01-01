import React, { useState } from "react";
import { StyleSheet, Text, TouchableOpacity, useWindowDimensions, View } from "react-native";

import Stars from "@/components/Stars";
import type { Palette } from "@/constants/Palette";
import { useThemedStyles } from "@/contexts/ThemeProvider";
import { localeTextProps } from "@/features/restaurant/lib/writingDirection";
import { useLocale } from "@/hooks/useLocale";
import i18n from "@/lib/i18n";
import type { DishReview } from "@/stores/useDishMediaEntriesStore";
import { MoreButton, SHEET_PADDING, timeOf } from "./CommentItem";

const LINE_HEIGHT = 20;
const LINES = 4;

/** コメントの対象のレビュー。本文は 4 行までとし、続きがある場合だけ「もっと見る」を表示する */
export function CommentedReview({ review, onMore }: { review: DishReview; onMore: (() => void) | null }) {
	const styles = useThemedStyles(createStyles);
	const { locale } = useLocale();
	const { fontScale } = useWindowDimensions();
	const [bodyHeight, setBodyHeight] = useState(0);
	const [isExpanded, setIsExpanded] = useState(false);
	const maxHeight = LINE_HEIGHT * LINES * fontScale;
	const isCut = !isExpanded && bodyHeight > maxHeight + 1;
	return (
		<View style={styles.container} testID="review-comments-target">
			<View style={styles.header}>
				<Text {...localeTextProps(locale, styles.name)} numberOfLines={1}>
					{review.username}
				</Text>
				<View style={styles.stars}>
					<Stars rating={review.rating} size={12} />
				</View>
				<Text style={styles.time}>{timeOf(review.created_at)}</Text>
				<View style={styles.spacer} />
				{onMore ? (
					<MoreButton
						label={i18n.t("ReviewComments.accessibility.moreReview", { name: review.username })}
						onPress={onMore}
						testID="review-comments-target-more"
					/>
				) : null}
			</View>
			{/* 省略しない高さを onLayout で測るため、行数ではなく高さで切る */}
			<View style={[styles.clip, !isExpanded && { maxHeight }]}>
				<Text
					{...localeTextProps(locale, styles.body)}
					onLayout={({ nativeEvent }) => setBodyHeight(nativeEvent.layout.height)}>
					{review.comment}
				</Text>
			</View>
			{isCut ? (
				<TouchableOpacity
					style={styles.seeMore}
					onPress={() => setIsExpanded(true)}
					hitSlop={{ top: 8, bottom: 8, left: 12, right: 24 }}
					accessibilityRole="button"
					testID="review-comments-see-more">
					<Text {...localeTextProps(locale, styles.seeMoreText)}>{i18n.t("DishMediaContent.actions.seeMore")}</Text>
				</TouchableOpacity>
			) : null}
		</View>
	);
}

const createStyles = (c: Palette) =>
	StyleSheet.create({
		container: {
			paddingHorizontal: SHEET_PADDING,
			paddingTop: 4,
			paddingBottom: 12,
			marginBottom: 8,
			borderBottomWidth: 1,
			borderBottomColor: c.borderMuted,
		},
		header: { flexDirection: "row", alignItems: "center", gap: 8, minHeight: 24 },
		name: { flexShrink: 1, fontSize: 14, fontWeight: "600", color: c.textPrimaryAlt },
		time: { flexShrink: 0, fontSize: 12, color: c.textSecondary },
		spacer: { flex: 1 },
		// Stars が右に持つ余白を打ち消し、間隔を揃える
		stars: { marginRight: -8 },
		clip: { overflow: "hidden", marginTop: 2 },
		body: { flexShrink: 0, fontSize: 14, lineHeight: LINE_HEIGHT, color: c.textPrimaryAlt },
		seeMore: { alignSelf: "flex-start", paddingVertical: 5 },
		seeMoreText: { fontSize: 12, lineHeight: 18, fontWeight: "600", color: c.textSecondary },
	});
