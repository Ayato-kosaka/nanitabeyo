import { fireEvent, render, screen } from "@testing-library/react";
import { expect, it, vi } from "vitest";
import { SubmitDialog } from "./SubmitDialog";

it("広告の表示と依頼の条件を示し、同意するまで審査へ提出できない", () => {
	const onSubmit = vi.fn();
	render(<SubmitDialog isBusy={false} onClose={vi.fn()} onSubmit={onSubmit} />);
	const text = document.body.textContent ?? "";
	for (const part of ["「PR」", "評価の点数", "ハッシュタグ", "抜き出して"]) expect(text).toContain(part);
	const submit = screen.getByRole("button", { name: "同意して提出する" });
	fireEvent.click(submit);
	expect(onSubmit).not.toHaveBeenCalled();
	expect(screen.getByRole("alert").textContent).toContain("同意");
	fireEvent.click(screen.getByRole("checkbox"));
	expect(screen.queryByRole("alert")).toBeNull();
	fireEvent.click(submit);
	expect(onSubmit).toHaveBeenCalledTimes(1);
});
