import type { DishMediaEntry } from "@shared/api/v1/res";
import { ChevronDown } from "lucide-react-native";
import React, { type ReactNode, useState } from "react";
import { Pressable, StyleSheet, Text, View, type StyleProp, type ViewStyle } from "react-native";
import { FixedColors } from "@/constants/Palette";
import { mediaIconShadow, thumbnailTextShadow } from "@/constants/mediaStyles";
import i18n from "@/lib/i18n";

type Sponsorship = DishMediaEntry["dish_media"]["sponsorship"];

/**
 * #2197 お店から報酬や無料の提供を受けた投稿の「PR」の表示。
 *
 * 【設計】
 * - 投稿を表示するすべての画面でこれを使う。募集の終了後も、機能フラグでも消さない（法令上の表示のため）。
 * - 小さいサムネイルでは、写真の色に左右されず読めるよう、暗い地に白い文字で固定する。
 */
export function PrBadge({ sponsorship, style }: { sponsorship: Sponsorship; style?: StyleProp<ViewStyle> }) {
	if (!sponsorship) return null;
	return (
		<View style={[styles.badge, style]} accessible accessibilityLabel={i18n.t("Rewards.prLabel")} testID="pr-badge">
			<Text style={styles.text} numberOfLines={1}>
				{i18n.t("Rewards.prLabel")}
			</Text>
		</View>
	);
}

/** 一覧のカードの読み上げ。先頭で「PR」と伝える */
export const labelWithPr = (sponsorship: Sponsorship, label: string): string =>
	sponsorship ? `${i18n.t("Rewards.prLabel")} ${label}` : label;

/**
 * カードと全画面の表示。選択すると、何の表示かをその場で説明する（再生は止めない）。
 *
 * #2234 【設計】同じ行に並ぶ価格帯と同じ «影つきの白い文字» にする。箱に入れると、料理の写真より目立つ。
 * 説明は行の下に開くため、同じ行に並べるものを `children` で受け取る。
 */
export function PrButton({ sponsorship, children }: { sponsorship: Sponsorship; children?: ReactNode }) {
	const [isOpen, setIsOpen] = useState(false);
	if (!sponsorship) return children ? <View style={styles.row}>{children}</View> : null;
	const { sponsorName } = sponsorship;
	const label = i18n.t("Rewards.prLabel");
	return (
		<View style={styles.block}>
			<View style={styles.row}>
				<Pressable
					onPress={() => setIsOpen((now) => !now)}
					hitSlop={{ top: 13, bottom: 13, left: 12, right: 12 }}
					accessibilityRole="button"
					accessibilityLabel={label}
					accessibilityHint={i18n.t("Rewards.prHint")}
					accessibilityState={{ expanded: isOpen }}
					style={({ pressed }) => [styles.button, pressed && styles.pressed]}
					testID="pr-button">
					<Text style={[styles.text, styles.buttonText]}>{label}</Text>
					<View style={[mediaIconShadow, isOpen && styles.flipped]}>
						<ChevronDown size={14} color={FixedColors.onMedia} strokeWidth={2.5} />
					</View>
				</Pressable>
				{children}
			</View>
			{isOpen ? (
				<View style={styles.note} accessibilityLiveRegion="polite" testID="pr-note">
					<Text style={styles.noteText}>
						{sponsorName ? i18n.t("Rewards.prBody", { store: sponsorName }) : i18n.t("Rewards.prBodyUnknown")}
					</Text>
				</View>
			) : null}
		</View>
	);
}

const styles = StyleSheet.create({
	badge: {
		alignSelf: "flex-start",
		flexShrink: 1,
		paddingHorizontal: 6,
		paddingVertical: 2,
		borderRadius: 4,
		backgroundColor: "rgba(0, 0, 0, 0.72)",
	},
	block: { alignItems: "flex-start", gap: 8 },
	row: { flexDirection: "row", alignItems: "center", gap: 8 },
	button: { flexDirection: "row", alignItems: "center", gap: 2 },
	pressed: { opacity: 0.7 },
	text: { fontSize: 11, lineHeight: 16, fontWeight: "700", color: FixedColors.onMedia },
	buttonText: { fontSize: 13, lineHeight: 18, ...thumbnailTextShadow },
	flipped: { transform: [{ rotate: "180deg" }] },
	note: { maxWidth: 320, padding: 12, borderRadius: 12, backgroundColor: "rgba(0, 0, 0, 0.8)" },
	noteText: { fontSize: 13, lineHeight: 20, color: FixedColors.onMedia },
});
