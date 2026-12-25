import type { LucideIcon } from "lucide-react-native";
import React from "react";
import { PrimaryButton } from "@/components/PrimaryButton";
import { FixedColors } from "@/constants/Palette";
import { useAppTheme } from "@/contexts/ThemeProvider";

/** 画面に 1 つだけの主ボタン。検索画面の主ボタンと同じ黒い地にそろえる */
export function SubmitButton({
	label,
	icon: Icon,
	onPress,
	isBusy,
	isDisabled,
	testID,
}: {
	label: string;
	icon?: LucideIcon;
	onPress: () => void;
	isBusy?: boolean;
	isDisabled?: boolean;
	testID?: string;
}) {
	const { colors } = useAppTheme();
	const background = isDisabled ? colors.ctaBackgroundDisabled : colors.ctaBackground;
	return (
		<PrimaryButton
			label={label}
			icon={Icon ? <Icon size={20} color={colors.ctaLabel} /> : undefined}
			onPress={onPress}
			loading={isBusy}
			disabled={isDisabled || isBusy}
			colors={[background, background]}
			labelStyle={{ color: colors.ctaLabel }}
			shadowColor={FixedColors.ctaShadow}
			testID={testID}
		/>
	);
}
