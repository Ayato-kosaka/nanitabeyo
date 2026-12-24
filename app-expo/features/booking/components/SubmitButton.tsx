import React from "react";
import { PrimaryButton } from "@/components/PrimaryButton";

/** 画面に 1 つだけの赤いボタン。高さと角の丸みを予約の画面でそろえる */
export function SubmitButton(props: {
	label: string;
	onPress: () => void;
	isBusy?: boolean;
	isDisabled?: boolean;
	testID?: string;
}) {
	const { label, onPress, isBusy, isDisabled, testID } = props;
	return (
		<PrimaryButton
			label={label}
			onPress={onPress}
			loading={isBusy}
			disabled={isDisabled || isBusy}
			borderRadius={12}
			contentStyle={{ minHeight: 50 }}
			testID={testID}
		/>
	);
}
