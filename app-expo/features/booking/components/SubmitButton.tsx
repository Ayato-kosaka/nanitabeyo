import React from "react";
import { PrimaryButton, type PrimaryButtonProps } from "@/components/PrimaryButton";

/** 画面に 1 つだけの赤いボタン。高さと角の丸みを予約の画面でそろえる */
export function SubmitButton(props: {
	label: string;
	onPress: () => void;
	isBusy?: boolean;
	isDisabled?: boolean;
	colors?: PrimaryButtonProps["colors"];
	testID?: string;
}) {
	const { label, onPress, isBusy, isDisabled, colors, testID } = props;
	return (
		<PrimaryButton
			label={label}
			onPress={onPress}
			loading={isBusy}
			disabled={isDisabled || isBusy}
			colors={colors}
			borderRadius={12}
			contentStyle={{ minHeight: 50 }}
			testID={testID}
		/>
	);
}
