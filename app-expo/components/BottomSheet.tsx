import { X } from "lucide-react-native";
import React, { type ReactNode } from "react";
import { Modal, Pressable, ScrollView, StyleSheet, TouchableOpacity, View } from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import type { Palette } from "@/constants/Palette";
import { useAppTheme, useThemedStyles } from "@/contexts/ThemeProvider";
import { useContentWidth } from "@/hooks/useContentWidth";
import { BalancedText } from "@/components/BalancedText";
import i18n from "@/lib/i18n";

type Props = {
	title: string;
	onClose: () => void;
	children: ReactNode;
	/** 内容の下に固定する操作 */
	footer?: ReactNode;
	testID?: string;
};

/**
 * #2235 画面の下から開く案内（店舗情報・特典の条件・メニューの品目など）。
 *
 * 【設計】`visible` を持たない。開いている間だけ描画し、閉じたら外す
 * （前回の内容や選択が、次に開いたときに残らない）。
 */
export function BottomSheet({ title, onClose, children, footer, testID }: Props) {
	const styles = useThemedStyles(createStyles);
	const { colors } = useAppTheme();
	const insets = useSafeAreaInsets();
	const width = useContentWidth();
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
						<BalancedText style={styles.title} accessibilityRole="header">
							{title}
						</BalancedText>
						<TouchableOpacity
							onPress={onClose}
							style={styles.close}
							accessibilityRole="button"
							accessibilityLabel={i18n.t("Common.close")}
							testID={testID ? `${testID}-close` : undefined}>
							<X size={22} color={colors.textPrimaryAlt} />
						</TouchableOpacity>
					</View>
					<ScrollView
						style={styles.body}
						contentContainerStyle={{ paddingBottom: footer ? 16 : Math.max(insets.bottom, 16) + 8 }}>
						{children}
					</ScrollView>
					{footer ? (
						<View style={[styles.footer, { paddingBottom: Math.max(insets.bottom, 16) }]}>{footer}</View>
					) : null}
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
			maxHeight: "88%",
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
		close: { width: 44, height: 44, margin: -11, alignItems: "center", justifyContent: "center" },
		body: { flexShrink: 1 },
		footer: { paddingHorizontal: 16, paddingTop: 12 },
	});
