import { act, render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { useState } from "react";
import { describe, expect, it, vi } from "vitest";
import { Field } from "../../ui";
import { AmountInput } from "./AmountInput";
import { stopAtDecimals } from "./wholeNumber";

function Price({ onChange }: { onChange: (value: number | null, hasDecimals: boolean) => void }) {
	const [value, setValue] = useState<number | null>(580);
	return (
		<Field label="価格">
			<AmountInput
				unit="円"
				value={value}
				onChange={(...entered) => {
					setValue(entered[0]);
					onChange(...entered);
				}}
			/>
		</Field>
	);
}
const open = () => {
	const onChange = vi.fn();
	render(<Price onChange={onChange} />);
	return { onChange, user: userEvent.setup(), input: screen.getByRole("textbox", { name: "価格" }) };
};

describe("金額の欄に小数を入力した場合", () => {
	it("欄を離れても入力した文字と理由を残し、切り捨てた金額を渡さない", async () => {
		const { onChange, user, input } = open();
		await user.clear(input);
		await user.type(input, "58.5");
		await user.tab();
		expect(input).toHaveValue("58.5");
		expect(input).toBeInvalid();
		expect(input).toHaveAccessibleDescription("価格は 1 円単位で入力してください");
		// 入力を始める前の値に戻す
		expect(onChange).toHaveBeenLastCalledWith(580, true);
	});
	it("再度欄を選択して 1 円単位の金額に直すと、理由を消し、その金額を渡す", async () => {
		const { onChange, user, input } = open();
		await user.clear(input);
		await user.type(input, "58.5");
		await user.tab();
		await user.clear(input);
		await user.type(input, "1,250");
		expect(input).not.toBeInvalid();
		expect(screen.queryByRole("alert")).toBeNull();
		await user.tab();
		expect(input).toHaveValue("1,250");
		expect(onChange).toHaveBeenLastCalledWith(1250, false);
	});
	it("保存の前に、その欄へ移動する。小数が無い場合は止めない", async () => {
		const { user, input } = open();
		expect(stopAtDecimals()).toBe(false);
		await user.clear(input);
		await user.type(input, "58.5");
		await user.tab();
		expect(input).not.toHaveFocus();
		expect(stopAtDecimals()).toBe(true);
		await act(() => new Promise((done) => requestAnimationFrame(done)));
		expect(input).toHaveFocus();
	});
});
