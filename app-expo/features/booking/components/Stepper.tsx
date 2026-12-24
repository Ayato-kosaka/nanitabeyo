import { Minus, Plus } from "lucide-react-native";
import React from "react";
import { Pressable, StyleSheet, Text, View } from "react-native";
import type { Palette } from "@/constants/Palette";
import { useAppTheme, useThemedStyles } from "@/contexts/ThemeProvider";
import { useHaptics } from "@/hooks/useHaptics";
import i18n from "@/lib/i18n";

/** ± だけで決める（人数・来られる時間）。数字の入力も、下から出る選択盤も出さない */
export function Stepper({
	label,
	text,
	canDecrease,
	canIncrease,
	onStep,
	testID,
}: {
	label: string;
	/** いまの値（«2名» «18:00»） */
	text: string;
	canDecrease: boolean;
	canIncrease: boolean;
	onStep: (delta: 1 | -1) => void;
	testID?: string;
}) {
	const styles = useThemedStyles(createStyles);
	const { colors } = useAppTheme();
	const { selectionChanged } = useHaptics();
	const button = (delta: 1 | -1, isEnabled: boolean) => {
		const name = delta === 1 ? "increase" : "decrease";
		const Icon = delta === 1 ? Plus : Minus;
		return (
			<Pressable
				onPress={() => {
					selectionChanged();
					onStep(delta);
				}}
				disabled={!isEnabled}
				accessibilityRole="button"
				accessibilityLabel={`${label} ${i18n.t(`Booking.${name}`)}`}
				accessibilityState={{ disabled: !isEnabled }}
				testID={testID ? `${testID}-${name}` : undefined}
				style={({ pressed }) => [styles.step, pressed && styles.pressed]}>
				<Icon size={18} color={isEnabled ? colors.textPrimaryAlt : colors.textTertiary} />
			</Pressable>
		);
	};
	return (
		<View style={styles.stepper}>
			{button(-1, canDecrease)}
			<Text
				style={styles.value}
				accessibilityLiveRegion="polite"
				accessibilityLabel={`${label} ${text}`}
				testID={testID}>
				{text}
			</Text>
			{button(1, canIncrease)}
		</View>
	);
}

const createStyles = (c: Palette) =>
	StyleSheet.create({
		stepper: {
			flexDirection: "row",
			alignItems: "center",
			alignSelf: "flex-start",
			borderRadius: 12,
			borderWidth: 1,
			borderColor: c.borderNeutral,
		},
		step: { width: 48, height: 48, alignItems: "center", justifyContent: "center" },
		pressed: { opacity: 0.5 },
		value: { minWidth: 56, textAlign: "center", fontSize: 16, fontWeight: "700", color: c.textPrimaryAlt },
	});
