import type { DishMediaEntry } from "@shared/api/v1/res";
import type { PrReason } from "@shared/domain/ads/disclosure";
import { ChevronDown } from "lucide-react-native";
import React, { useState } from "react";
import { Pressable, StyleSheet, Text, View, type StyleProp, type ViewStyle } from "react-native";
import { FixedColors } from "@/constants/Palette";
import i18n from "@/lib/i18n";

type Sponsorship = DishMediaEntry["dish_media"]["sponsorship"];

/**
 * #2197 店舗から報酬や無償の提供を受けた投稿の「PR」の表示。
 *
 * 【設計】
 * - 投稿を表示するすべての画面でこれを使う。募集の終了後も、機能フラグでも消さない（法令上の表示のため）。
 * - 写真と動画の色に左右されず読めるよう、暗い地に白い文字で固定する。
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

/** 表示の理由。理由ごとに 1 文で示す。理由の無い応答（古い API）には、どの理由にも当てはまる文を使う */
function noteOf({ sponsorName, reasons }: NonNullable<Sponsorship>): string {
	const store = sponsorName ?? i18n.t("Rewards.prStore");
	const known: readonly PrReason[] = reasons?.length ? reasons : ["operator"];
	return [
		...known.map((reason) => i18n.t(`Rewards.prReason.${reason}`, { store })),
		i18n.t("Rewards.prRanking"),
		i18n.t("Rewards.prSetting"),
	].join("\n");
}

/** 全画面で再生中の表示。選択すると、何の表示かをその場で説明する（再生は止めない） */
export function PrButton({ sponsorship }: { sponsorship: Sponsorship }) {
	const [isOpen, setIsOpen] = useState(false);
	if (!sponsorship) return null;
	const label = i18n.t("Rewards.prLabel");
	return (
		<View style={styles.block}>
			<Pressable
				onPress={() => setIsOpen((now) => !now)}
				hitSlop={{ top: 12, bottom: 12, left: 12, right: 12 }}
				accessibilityRole="button"
				accessibilityLabel={label}
				accessibilityHint={i18n.t("Rewards.prHint")}
				accessibilityState={{ expanded: isOpen }}
				style={({ pressed }) => [styles.badge, styles.button, pressed && styles.pressed]}
				testID="pr-button">
				<Text style={[styles.text, styles.buttonText]}>{label}</Text>
				<ChevronDown size={14} color={FixedColors.onMedia} style={isOpen && styles.flipped} />
			</Pressable>
			{isOpen ? (
				<View style={styles.note} accessibilityLiveRegion="polite" testID="pr-note">
					<Text style={styles.noteText}>{noteOf(sponsorship)}</Text>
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
	block: { alignItems: "flex-start", gap: 6, marginBottom: 6 },
	button: {
		flexDirection: "row",
		alignItems: "center",
		gap: 2,
		paddingHorizontal: 8,
		paddingVertical: 4,
		borderWidth: 1,
		borderColor: FixedColors.badgeBorder,
	},
	pressed: { opacity: 0.7 },
	text: { fontSize: 11, lineHeight: 16, fontWeight: "700", color: FixedColors.onMedia },
	buttonText: { fontSize: 13, lineHeight: 18 },
	flipped: { transform: [{ rotate: "180deg" }] },
	note: { maxWidth: 320, padding: 12, borderRadius: 12, backgroundColor: "rgba(0, 0, 0, 0.8)" },
	noteText: { fontSize: 13, lineHeight: 20, color: FixedColors.onMedia },
});
