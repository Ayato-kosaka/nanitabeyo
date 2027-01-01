import { X } from "lucide-react-native";
import React, { forwardRef } from "react";
import {
	Platform,
	StyleSheet,
	Text,
	TextInput,
	TouchableOpacity,
	View,
	type TextInputProps,
	type TextStyle,
} from "react-native";

import { PrimaryButton } from "@/components/PrimaryButton";
import { FixedColors, type Palette } from "@/constants/Palette";
import { useAppTheme, useThemedStyles } from "@/contexts/ThemeProvider";
import { localeTextProps } from "@/features/restaurant/lib/writingDirection";
import { useLocale } from "@/hooks/useLocale";
import i18n from "@/lib/i18n";
import type { useCommentComposer } from "../hooks/useCommentComposer";
import { SHEET_PADDING } from "./CommentItem";

/** web の textarea は、指定しないと 2 行から始まり、中身に合わせて伸びない。端末の TextInput と同じにする */
const IS_WEB = Platform.OS === "web";
const WEB_ROWS = (IS_WEB ? { rows: 1 } : {}) as TextInputProps;
const WEB_GROW = IS_WEB ? ({ fieldSizing: "content" } as TextStyle) : null;

export const CommentComposer = forwardRef<TextInput, { composer: ReturnType<typeof useCommentComposer> }>(
	function CommentComposer({ composer }, inputRef) {
		const styles = useThemedStyles(createStyles);
		const { colors } = useAppTheme();
		const { locale } = useLocale();
		const { body, replyTo, isSending, failure, canSend, remaining, setBody, setReplyTo, submit } = composer;
		const isDisabled = !canSend || isSending;
		return (
			<View>
				{replyTo ? (
					<View style={styles.replyBar} testID="review-comment-replying">
						<Text {...localeTextProps(locale, styles.replyText)} numberOfLines={1}>
							{replyTo.name
								? i18n.t("ReviewComments.replyingTo", { name: replyTo.name })
								: i18n.t("ReviewComments.reply")}
						</Text>
						<TouchableOpacity
							onPress={() => setReplyTo(null)}
							disabled={isSending}
							hitSlop={{ top: 14, bottom: 14, left: 14, right: 14 }}
							accessibilityRole="button"
							accessibilityLabel={i18n.t("ReviewComments.accessibility.cancelReply")}
							testID="review-comment-cancel-reply">
							<X size={16} color={colors.textSecondary} />
						</TouchableOpacity>
					</View>
				) : null}
				{failure ? (
					<View style={styles.failure} accessibilityRole="alert" testID="review-comment-send-error">
						<Text {...localeTextProps(locale, styles.failureText)}>{failure.message}</Text>
						{failure.canResend ? (
							<TouchableOpacity
								onPress={submit}
								hitSlop={{ top: 12, bottom: 12, left: 12, right: 12 }}
								accessibilityRole="button"
								testID="review-comment-resend">
								<Text style={styles.resend}>{i18n.t("ReviewComments.resend")}</Text>
							</TouchableOpacity>
						) : null}
					</View>
				) : null}
				<View style={styles.inputRow}>
					<TextInput
						ref={inputRef}
						{...localeTextProps(locale, [styles.input, WEB_GROW])}
						{...WEB_ROWS}
						value={body}
						onChangeText={setBody}
						editable={!isSending}
						multiline
						placeholder={i18n.t("ReviewComments.placeholder")}
						placeholderTextColor={colors.textPlaceholder}
						accessibilityLabel={i18n.t("ReviewComments.placeholder")}
						testID="review-comment-input"
					/>
					<PrimaryButton
						label={isSending ? "" : i18n.t("ReviewComments.send")}
						accessibilityLabel={i18n.t("ReviewComments.send")}
						onPress={submit}
						disabled={isDisabled}
						loading={isSending}
						loadingIndicatorType="native"
						colors={isDisabled && !isSending ? [colors.ctaBackgroundDisabled, colors.ctaBackgroundDisabled] : undefined}
						contentStyle={styles.send}
						labelStyle={styles.sendLabel}
						testID="review-comment-send"
					/>
				</View>
				{remaining !== null ? (
					<Text
						{...localeTextProps(locale, [styles.remaining, remaining < 0 && styles.over])}
						testID="review-comment-remaining">
						{remaining < 0
							? i18n.t("ReviewComments.over", { count: -remaining })
							: i18n.t("ReviewComments.remaining", { count: remaining })}
					</Text>
				) : null}
			</View>
		);
	},
);

const createStyles = (c: Palette) =>
	StyleSheet.create({
		replyBar: {
			flexDirection: "row",
			alignItems: "center",
			gap: 12,
			paddingHorizontal: SHEET_PADDING,
			paddingTop: 10,
		},
		replyText: { flex: 1, fontSize: 12, lineHeight: 18, color: c.textSecondary },
		failure: {
			flexDirection: "row",
			alignItems: "center",
			gap: 12,
			paddingHorizontal: SHEET_PADDING,
			paddingTop: 10,
		},
		failureText: { flex: 1, fontSize: 12, lineHeight: 18, color: c.danger },
		resend: { fontSize: 14, fontWeight: "600", color: c.textPrimaryAlt, textDecorationLine: "underline" },
		inputRow: {
			flexDirection: "row",
			alignItems: "flex-end",
			gap: 8,
			paddingHorizontal: SHEET_PADDING,
			paddingTop: 10,
		},
		input: {
			flex: 1,
			minHeight: 44,
			maxHeight: 124,
			paddingHorizontal: 12,
			paddingTop: 11,
			paddingBottom: 11,
			borderWidth: 1,
			borderColor: c.borderMuted,
			borderRadius: 8,
			fontSize: 15,
			lineHeight: 20,
			color: c.textPrimaryAlt,
			textAlignVertical: "top",
		},
		send: { minWidth: 64, height: 44, paddingVertical: 0, gap: 0 },
		sendLabel: { fontSize: 15, letterSpacing: 0, color: FixedColors.onFilled },
		remaining: {
			paddingHorizontal: SHEET_PADDING,
			paddingTop: 4,
			fontSize: 12,
			lineHeight: 16,
			color: c.textSecondary,
		},
		over: { color: c.danger },
	});
