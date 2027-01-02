import { X } from "lucide-react-native";
import React, { type ReactNode } from "react";
import { Modal, Pressable, ScrollView, StyleSheet, Text, TouchableOpacity, View } from "react-native";
import type { Palette } from "@/constants/Palette";
import { useAppTheme, useThemedStyles } from "@/contexts/ThemeProvider";
import { useContentWidth } from "@/hooks/useContentWidth";
import { useSheetBottomPadding } from "@/hooks/useSheetBottomPadding";
import i18n from "@/lib/i18n";

/**
 * 画面の下から開く案内（店舗情報・クーポンの条件など）。
 *
 * 【設計】`visible` を持たない。開いている間だけ描画し、閉じたら外す
 * （前回の内容や位置が、次に開いたときに残らない）。
 */
export function BottomSheet({
	title,
	onClose,
	children,
	testID,
}: {
	title: string;
	onClose: () => void;
	children: ReactNode;
	testID?: string;
}) {
	const styles = useThemedStyles(createStyles);
	const { colors } = useAppTheme();
	const width = useContentWidth();
	const paddingBottom = useSheetBottomPadding(24);
	return (
		<Modal visible transparent animationType="slide" onRequestClose={onClose} accessibilityViewIsModal>
			<View style={styles.backdrop}>
				<Pressable
					style={StyleSheet.absoluteFill}
					onPress={onClose}
					accessibilityElementsHidden
					importantForAccessibility="no-hide-descendants"
				/>
				<View style={[styles.sheet, { width }]} testID={testID}>
					<View style={styles.header}>
						<Text style={styles.title} accessibilityRole="header">
							{title}
						</Text>
						<TouchableOpacity
							onPress={onClose}
							style={styles.close}
							accessibilityRole="button"
							accessibilityLabel={i18n.t("Common.close")}
							testID={testID ? `${testID}-close` : undefined}>
							<X size={20} color={colors.textSecondary} />
						</TouchableOpacity>
					</View>
					<ScrollView style={styles.body} contentContainerStyle={{ paddingBottom }}>
						{children}
					</ScrollView>
				</View>
			</View>
		</Modal>
	);
}

const createStyles = (c: Palette) =>
	StyleSheet.create({
		backdrop: {
			flex: 1,
			justifyContent: "flex-end",
			alignItems: "center",
			backgroundColor: "rgba(0, 0, 0, 0.45)",
		},
		sheet: {
			maxHeight: "85%",
			borderTopLeftRadius: 20,
			borderTopRightRadius: 20,
			overflow: "hidden",
			backgroundColor: c.surface,
		},
		header: {
			flexDirection: "row",
			alignItems: "center",
			gap: 12,
			paddingHorizontal: 16,
			paddingTop: 20,
			paddingBottom: 12,
		},
		title: { flex: 1, fontSize: 17, lineHeight: 24, fontWeight: "700", color: c.textPrimaryAlt },
		// ブラウザーでは hitSlop が効かない。見た目の位置を変えずに、押せる範囲を 44 にする
		close: { width: 44, height: 44, margin: -12, alignItems: "center", justifyContent: "center" },
		body: { flexShrink: 1 },
	});
