import type { RewardOffer } from "@shared/contracts/rewards";
import * as Clipboard from "expo-clipboard";
import { X } from "lucide-react-native";
import React from "react";
import { Modal, Pressable, StyleSheet, TouchableOpacity, View } from "react-native";
import type { Palette } from "@/constants/Palette";
import { useSnackbar } from "@/contexts/SnackbarProvider";
import { useAppTheme, useThemedStyles } from "@/contexts/ThemeProvider";
import { SecondaryButton } from "@/features/booking/components/parts";
import { SubmitButton } from "@/features/booking/components/SubmitButton";
import { withWritingDirection } from "@/features/restaurant/lib/writingDirection";
import { Txt } from "@/features/rewards/components/parts";
import { useRewardFormat } from "@/features/rewards/lib/format";
import { SupportHow } from "@/features/support/components/SupportHow";
import { useSheetBottomPadding } from "@/hooks/useSheetBottomPadding";
import i18n from "@/lib/i18n";
import { isRtlLocale } from "@/lib/rtlLocales";

export type SupportSheetContent =
	/** 報酬の仕組みと、記録・応援の操作 */
	| { kind: "reward"; reward: RewardOffer; onRecord: () => void; onSupport: (() => void) | null }
	/** アプリでの支払いの案内。url は、その店舗の応援の画面 */
	| { kind: "guide"; storeName: string; url: string };

/**
 * 店舗の応援の、下からのシート。
 *
 * 【設計】仕組みの説明から支払いの案内へは、同じシートの中で切り替える。
 * iOS では、1 枚目が閉じ終わる前に 2 枚目のシートを開けない。
 */
export function SupportSheet({ content, onClose }: { content: SupportSheetContent; onClose: () => void }) {
	const styles = useThemedStyles(createStyles);
	const { colors } = useAppTheme();
	const paddingBottom = useSheetBottomPadding(20);
	return (
		<Modal visible transparent animationType="slide" onRequestClose={onClose} accessibilityViewIsModal>
			<View style={styles.backdrop}>
				<Pressable
					style={styles.backdropTouchable}
					onPress={onClose}
					accessibilityElementsHidden
					importantForAccessibility="no-hide-descendants"
				/>
				<View
					{...withWritingDirection(isRtlLocale(i18n.locale) ? "rtl" : "ltr", [styles.sheet, { paddingBottom }])}
					testID={content.kind === "reward" ? "support-reward-sheet" : "support-guide-sheet"}>
					<View style={styles.header}>
						<Txt style={styles.title} accessibilityRole="header">
							{content.kind === "reward"
								? i18n.t("Support.target")
								: i18n.t("Support.supportNamed", { name: content.storeName })}
						</Txt>
						<TouchableOpacity
							onPress={onClose}
							hitSlop={4}
							style={styles.close}
							accessibilityRole="button"
							accessibilityLabel={i18n.t("Common.close")}
							testID="support-sheet-close">
							<X size={20} color={colors.textSecondary} />
						</TouchableOpacity>
					</View>
					{content.kind === "reward" ? (
						<RewardContent {...content} />
					) : (
						<GuideContent url={content.url} onCopied={onClose} />
					)}
				</View>
			</View>
		</Modal>
	);
}

function RewardContent({
	reward,
	onRecord,
	onSupport,
}: Omit<Extract<SupportSheetContent, { kind: "reward" }>, "kind">) {
	const styles = useThemedStyles(createStyles);
	const format = useRewardFormat();
	return (
		<>
			<Txt testID="support-reward-summary">{format.summary(reward)}</Txt>
			<View style={styles.body}>
				<SupportHow periodDays={reward.periodDays} />
			</View>
			<View style={styles.actions}>
				<SubmitButton label={i18n.t("SnsImport.tabs.eaten")} onPress={onRecord} testID="support-record-button" />
				{onSupport ? (
					<SecondaryButton label={i18n.t("Support.supportStore")} onPress={onSupport} testID="support-store-button" />
				) : null}
			</View>
		</>
	);
}

function GuideContent({ url, onCopied }: { url: string; onCopied: () => void }) {
	const styles = useThemedStyles(createStyles);
	const { showSnackbar } = useSnackbar();
	const copy = async () => {
		await Clipboard.setStringAsync(url);
		// Android では、シートを閉じるまで Snackbar がシートの後ろに隠れる
		onCopied();
		showSnackbar(i18n.t("Support.linkCopied"), { isAboveBottomAction: true });
	};
	return (
		<>
			<Txt style={styles.guide}>{i18n.t("Support.guide")}</Txt>
			{/* URL は、右から左の言語でも左から読む。長押しで選ぶとブラウザを開ける端末があるため、選択できる文字にしない */}
			<View {...withWritingDirection("ltr", styles.url)}>
				<Txt tone="note" testID="support-guide-url">
					{url}
				</Txt>
			</View>
			<View style={styles.actions}>
				<SubmitButton label={i18n.t("Support.copyLink")} onPress={() => void copy()} testID="support-copy-button" />
			</View>
		</>
	);
}

const createStyles = (c: Palette) =>
	StyleSheet.create({
		backdrop: { flex: 1, justifyContent: "flex-end", backgroundColor: "rgba(0,0,0,0.45)" },
		backdropTouchable: { ...StyleSheet.absoluteFillObject },
		sheet: {
			backgroundColor: c.surface,
			borderTopLeftRadius: 20,
			borderTopRightRadius: 20,
			paddingHorizontal: 20,
			paddingTop: 16,
		},
		header: { flexDirection: "row", alignItems: "center", justifyContent: "space-between", gap: 12, marginBottom: 6 },
		title: { flex: 1, fontSize: 17, lineHeight: 24, fontWeight: "700" },
		// 40px 角を押せる範囲にし、見た目の位置は変えない
		close: { padding: 10, margin: -10 },
		body: { paddingTop: 20, paddingBottom: 24 },
		guide: { marginTop: 6, lineHeight: 22 },
		url: { marginTop: 14, marginBottom: 20 },
		actions: { gap: 8 },
	});
