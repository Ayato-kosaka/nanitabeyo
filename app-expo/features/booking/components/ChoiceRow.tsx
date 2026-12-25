import { Image } from "expo-image";
import React from "react";
import { Pressable, StyleSheet, Text, View } from "react-native";
import { BalancedText } from "@/components/BalancedText";
import type { Palette } from "@/constants/Palette";
import { useThemedStyles } from "@/contexts/ThemeProvider";
import { CheckBadge } from "@/features/booking/components/parts";
import { localeTextProps } from "@/features/restaurant/lib/writingDirection";
import { useHaptics } from "@/hooks/useHaptics";
import i18n from "@/lib/i18n";

/**
 * 1 つだけ選ぶ一覧の 1 件（コース・クーポン）。
 *
 * #2236 【設計】コースは料理の写真を横幅いっぱいに見せて選んでもらう。選択中の示し方は、検索画面の画像の選択肢と同じ
 * （黒い枠と右上のチェック）。
 */
export function ChoiceRow({
	name,
	price,
	duration,
	note,
	description,
	imageUrl,
	isSelected,
	onPress,
	testID,
}: {
	name: string;
	price?: string;
	/** 滞在の時間。価格と同じ行に続ける */
	duration?: string;
	note?: string;
	description?: string | null;
	imageUrl?: string;
	isSelected: boolean;
	onPress: () => void;
	testID?: string;
}) {
	const styles = useThemedStyles(createStyles);
	const { selectionChanged } = useHaptics();
	return (
		<Pressable
			onPress={() => {
				selectionChanged();
				onPress();
			}}
			accessibilityRole="radio"
			aria-checked={isSelected}
			accessibilityLabel={[name, price, duration, note, description].filter(Boolean).join(" ")}
			testID={testID}
			style={({ pressed }) => [styles.card, isSelected && styles.selected, pressed && styles.pressed]}>
			{imageUrl ? <Image source={{ uri: imageUrl }} style={styles.image} contentFit="cover" alt="" /> : null}
			<View style={styles.text}>
				<BalancedText {...localeTextProps(i18n.locale, styles.name)}>{name}</BalancedText>
				{price || duration ? (
					<Text {...localeTextProps(i18n.locale, styles.duration)}>
						{price ? <Text style={styles.price}>{price}</Text> : null}
						{price && duration ? i18n.t("Booking.listSeparator") : null}
						{duration}
					</Text>
				) : null}
				{note ? <Text {...localeTextProps(i18n.locale, styles.note)}>{note}</Text> : null}
				{description ? <Text {...localeTextProps(i18n.locale, styles.note)}>{description}</Text> : null}
			</View>
			{isSelected ? <CheckBadge size={20} /> : null}
		</Pressable>
	);
}

const createStyles = (c: Palette) =>
	StyleSheet.create({
		card: {
			borderRadius: 16,
			borderWidth: 2,
			borderColor: c.borderFaint,
			backgroundColor: c.surface,
			overflow: "visible",
		},
		selected: { borderColor: c.borderContrast },
		pressed: { opacity: 0.6 },
		image: {
			width: "100%",
			aspectRatio: 16 / 9,
			borderTopLeftRadius: 14,
			borderTopRightRadius: 14,
			backgroundColor: c.surfacePlaceholder,
		},
		text: { minHeight: 52, justifyContent: "center", gap: 4, paddingHorizontal: 14, paddingVertical: 12 },
		name: { fontSize: 15, lineHeight: 22, fontWeight: "700", color: c.textPrimary },
		price: { fontSize: 14, lineHeight: 20, fontWeight: "600", color: c.textPrimaryAlt },
		duration: { fontSize: 13, lineHeight: 20, color: c.textSecondary },
		note: { fontSize: 13, lineHeight: 19, color: c.textSecondary },
	});
