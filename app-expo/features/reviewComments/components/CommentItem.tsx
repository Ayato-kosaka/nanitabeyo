import { Ellipsis } from "lucide-react-native";
import React from "react";
import { StyleSheet, Text, TouchableOpacity, View } from "react-native";

import { UserAvatar } from "@/components/UserAvatar";
import type { Palette } from "@/constants/Palette";
import { useAppTheme, useThemedStyles } from "@/contexts/ThemeProvider";
import { localeTextProps } from "@/features/restaurant/lib/writingDirection";
import { useLocale } from "@/hooks/useLocale";
import { dateStringToTimestamp } from "@/lib/frontend-utils";
import i18n from "@/lib/i18n";
import type { DishReviewComment } from "@shared/api/v1/res";
import { nameOf } from "../threads";

const AVATAR = 32;
const REPLY_AVATAR = 24;
const GAP = 10;
export const SHEET_PADDING = 20;

/** 端末の時計が遅れていても、登録した直後を「-3秒前」と表示しない */
export const timeOf = (createdAt: string): string =>
	dateStringToTimestamp(Date.parse(createdAt) > Date.now() ? new Date().toISOString() : createdAt);

/** 右上の「…」。通報・ブロック・削除を開く */
export function MoreButton({ label, onPress, testID }: { label: string; onPress: () => void; testID: string }) {
	const { colors } = useAppTheme();
	return (
		<TouchableOpacity
			onPress={onPress}
			hitSlop={{ top: 12, bottom: 12, left: 14, right: 14 }}
			accessibilityRole="button"
			accessibilityLabel={label}
			testID={testID}>
			<Ellipsis size={18} color={colors.textSecondary} />
		</TouchableOpacity>
	);
}

interface CommentItemProps {
	comment: DishReviewComment;
	isReply: boolean;
	/** 返信先の名前。返信先が表示されていない場合と、名前が無い場合は null */
	replyToName: string | null;
	/** お知らせから開いた、または今送信したコメント */
	isFocused: boolean;
	onReply: () => void;
	onMore: () => void;
}

/** コメント 1 件。返信は 1 段だけ字下げする */
export function CommentItem({ comment, isReply, replyToName, isFocused, onReply, onMore }: CommentItemProps) {
	const styles = useThemedStyles(createStyles);
	const { locale } = useLocale();
	const { author, store } = comment;
	const name: string = nameOf(comment) ?? i18n.t("ReviewComments.noName");
	return (
		<View
			style={[styles.row, isReply && styles.reply, isFocused && styles.focused]}
			testID={`review-comment-${comment.id}`}>
			<UserAvatar uri={author?.avatarUrls?.sm} size={isReply ? REPLY_AVATAR : AVATAR} isStore={store !== null} />
			<View style={styles.content}>
				<View style={styles.header}>
					<Text {...localeTextProps(locale, styles.name)} numberOfLines={1}>
						{name}
					</Text>
					{store ? <Text style={styles.storeLabel}>{i18n.t("ReviewComments.store")}</Text> : null}
					<Text style={styles.time}>{timeOf(comment.createdAt)}</Text>
					<View style={styles.spacer} />
					<MoreButton
						label={i18n.t("ReviewComments.accessibility.more", { name })}
						onPress={onMore}
						testID={`review-comment-more-${comment.id}`}
					/>
				</View>
				{replyToName ? (
					<Text {...localeTextProps(locale, styles.replyTo)} numberOfLines={1}>
						{i18n.t("ReviewComments.replyTo", { name: replyToName })}
					</Text>
				) : null}
				<Text {...localeTextProps(locale, styles.body)}>{comment.body}</Text>
				<TouchableOpacity
					style={styles.replyButton}
					onPress={onReply}
					hitSlop={{ top: 8, bottom: 8, left: 12, right: 24 }}
					accessibilityRole="button"
					accessibilityLabel={i18n.t("ReviewComments.accessibility.reply", { name })}
					testID={`review-comment-reply-${comment.id}`}>
					<Text {...localeTextProps(locale, styles.replyButtonText)}>{i18n.t("ReviewComments.reply")}</Text>
				</TouchableOpacity>
			</View>
		</View>
	);
}

/**
 * 返信先が表示されていない返信の、返信先の位置。
 * 削除とブロックのどちらであるかは書かない。API の応答からは区別できず、ブロックされた人に、ブロックされたことを伝えないため
 */
export function MissingComment() {
	const styles = useThemedStyles(createStyles);
	const { locale } = useLocale();
	return (
		<View style={styles.row} testID="review-comment-missing">
			<Text {...localeTextProps(locale, styles.missing)}>{i18n.t("ReviewComments.unavailable")}</Text>
		</View>
	);
}

const createStyles = (c: Palette) =>
	StyleSheet.create({
		row: {
			flexDirection: "row",
			gap: GAP,
			paddingHorizontal: SHEET_PADDING,
			paddingVertical: 8,
		},
		reply: { paddingStart: SHEET_PADDING + AVATAR + GAP },
		focused: { backgroundColor: c.surfaceMuted },
		content: { flex: 1 },
		header: { flexDirection: "row", alignItems: "center", gap: 6, minHeight: 20 },
		name: { flexShrink: 1, fontSize: 14, fontWeight: "600", color: c.textPrimaryAlt },
		storeLabel: {
			fontSize: 12,
			lineHeight: 16,
			paddingHorizontal: 5,
			borderWidth: 1,
			borderColor: c.borderNeutral,
			borderRadius: 4,
			color: c.textSecondaryStrong,
		},
		time: { flexShrink: 0, fontSize: 12, color: c.textSecondary },
		spacer: { flex: 1 },
		replyTo: { fontSize: 12, lineHeight: 18, color: c.textSecondary },
		body: { marginTop: 2, fontSize: 14, lineHeight: 20, color: c.textPrimaryAlt },
		// 文字の上下を含めて 28。hitSlop を足して 44 にする
		replyButton: { alignSelf: "flex-start", paddingVertical: 5 },
		replyButtonText: { fontSize: 12, lineHeight: 18, fontWeight: "600", color: c.textSecondary },
		missing: { fontSize: 14, lineHeight: 20, color: c.textSecondary },
	});
