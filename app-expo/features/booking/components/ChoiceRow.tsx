import { Image } from "expo-image";
import React from "react";
import { Pressable, StyleSheet, Text, View } from "react-native";
import { RowDivider } from "@/components/Section";
import type { Palette } from "@/constants/Palette";
import { useThemedStyles } from "@/contexts/ThemeProvider";
import { localeTextProps } from "@/features/restaurant/lib/writingDirection";
import { useHaptics } from "@/hooks/useHaptics";
import i18n from "@/lib/i18n";

/** 1 つだけ選ぶ一覧の 1 行（コース・クーポン） */
export function ChoiceRow({
	name,
	note,
	description,
	imageUrl,
	isSelected,
	isLast,
	onPress,
	testID,
}: {
	name: string;
	note?: string;
	description?: string | null;
	imageUrl?: string;
	isSelected: boolean;
	/** 最後の行。下に罫線を引かない */
	isLast?: boolean;
	onPress: () => void;
	testID?: string;
}) {
	const styles = useThemedStyles(createStyles);
	const { selectionChanged } = useHaptics();
	return (
		<>
			<Pressable
				onPress={() => {
					selectionChanged();
					onPress();
				}}
				accessibilityRole="radio"
				accessibilityState={{ checked: isSelected }}
				accessibilityLabel={[name, note, description].filter(Boolean).join(" ")}
				testID={testID}
				style={({ pressed }) => [styles.row, pressed && styles.pressed]}>
				<View style={[styles.radio, isSelected && styles.radioOn]}>
					{isSelected ? <View style={styles.dot} /> : null}
				</View>
				<View style={styles.text}>
					<Text {...localeTextProps(i18n.locale, styles.name)}>{name}</Text>
					{note ? <Text {...localeTextProps(i18n.locale, styles.note)}>{note}</Text> : null}
					{description ? <Text {...localeTextProps(i18n.locale, styles.note)}>{description}</Text> : null}
				</View>
				{imageUrl ? <Image source={{ uri: imageUrl }} style={styles.image} contentFit="cover" /> : null}
			</Pressable>
			{isLast ? null : <RowDivider inset={false} />}
		</>
	);
}

const createStyles = (c: Palette) =>
	StyleSheet.create({
		row: {
			flexDirection: "row",
			alignItems: "flex-start",
			gap: 12,
			minHeight: 56,
			paddingVertical: 14,
		},
		pressed: { opacity: 0.6 },
		radio: {
			width: 22,
			height: 22,
			borderRadius: 11,
			borderWidth: 1.5,
			borderColor: c.textSecondary,
			alignItems: "center",
			justifyContent: "center",
		},
		radioOn: { borderWidth: 2, borderColor: c.borderContrast },
		dot: { width: 12, height: 12, borderRadius: 6, backgroundColor: c.borderContrast },
		text: { flex: 1, gap: 3 },
		name: { fontSize: 15, lineHeight: 22, fontWeight: "700", color: c.textPrimaryAlt },
		note: { fontSize: 13, lineHeight: 19, color: c.textSecondary },
		image: { width: 60, height: 80, borderRadius: 8, backgroundColor: c.surfacePlaceholder },
	});
