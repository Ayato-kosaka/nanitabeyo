import { act, render, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { useState, type ReactNode } from "react";
import { MemoryRouter } from "react-router";
import { afterEach, describe, expect, it, vi } from "vitest";
import { ApiError } from "../lib/api";
import {
	Button,
	ChipGroup,
	Combobox,
	ConfirmDialog,
	Dialog,
	ErrorState,
	Field,
	Input,
	LinkTabs,
	PinPad,
	Stepper,
	Tabs,
	Toaster,
	dismissToast,
	showToast,
} from ".";

afterEach(() => {
	act(dismissToast);
	vi.unstubAllGlobals();
	vi.restoreAllMocks();
});

describe("名前・説明・間違いが、目でも読み上げでも同じ欄につながる", () => {
	it("Field の中の入力", () => {
		render(
			<Field label="電話番号" hint="ハイフンは無くてよい" error="市外局番から入れてください" isRequired>
				<Input />
			</Field>,
		);
		const input = screen.getByRole("textbox", { name: /電話番号/ });
		expect(input).toBeInvalid();
		expect(input).toHaveAccessibleDescription("ハイフンは無くてよい 市外局番から入れてください");
	});
	it("押せないボタンは、理由も読める", () => {
		render(<Button disabledReason="人数を入れてください">入れる</Button>);
		const button = screen.getByRole("button", { name: "入れる" });
		expect(button).toHaveAccessibleDescription("人数を入れてください");
	});
});

describe("窓", () => {
	function Example({ onClose = () => {} }: { onClose?: () => void }) {
		const [isOpen, setIsOpen] = useState(false);
		return (
			<>
				<button onClick={() => setIsOpen(true)}>開く</button>
				<Dialog
					isOpen={isOpen}
					title="卓を選ぶ"
					onClose={() => {
						setIsOpen(false);
						onClose();
					}}>
					<button>T1</button>
				</Dialog>
			</>
		);
	}
	it("開くと中へ、Esc で閉じると押したボタンへ戻る。外へは出ない", async () => {
		const user = userEvent.setup();
		render(<Example />);
		await user.click(screen.getByText("開く"));
		const dialog = screen.getByRole("dialog", { name: "卓を選ぶ" });
		expect(dialog).toHaveFocus();
		for (let i = 0; i < 4; i++) {
			await user.tab();
			expect(dialog).toContainElement(document.activeElement as HTMLElement);
		}
		await user.keyboard("{Escape}");
		expect(screen.queryByRole("dialog")).toBeNull();
		expect(screen.getByText("開く")).toHaveFocus();
	});
	it("送信の結果を待つ間（isLocked）は、Esc でも × でも閉じない", async () => {
		const onClose = vi.fn();
		render(
			<Dialog isOpen isLocked title="席の移動の確認" onClose={onClose}>
				<p>内訳</p>
			</Dialog>,
		);
		await userEvent.keyboard("{Escape}");
		expect(screen.getByRole("button", { name: "閉じる" })).toBeDisabled();
		expect(onClose).not.toHaveBeenCalled();
	});
	it("本文が収まらず、選択できるものも無いときだけ、本文に Tab で入ってスクロールできる", async () => {
		vi.stubGlobal(
			"ResizeObserver",
			class {
				constructor(private readonly changed: () => void) {}
				observe() {
					queueMicrotask(this.changed);
				}
				disconnect() {}
			},
		);
		vi.spyOn(Element.prototype, "clientHeight", "get").mockReturnValue(100);
		const height = vi.spyOn(Element.prototype, "scrollHeight", "get").mockReturnValue(300);
		const open = (body: ReactNode) =>
			render(
				<Dialog isOpen title="席の移動の確認" onClose={() => {}} footer={<Button>登録する</Button>}>
					{body}
				</Dialog>,
			);
		const areaOf = () => screen.queryByRole("group", { name: "席の移動の確認" });
		const settle = () => act(async () => {});
		const user = userEvent.setup();

		const long = open(<p>内訳</p>);
		await settle();
		await user.tab();
		await user.tab();
		expect(areaOf()).toHaveFocus();
		expect(areaOf()).toHaveTextContent("内訳");
		long.unmount();

		const withField = open(<input aria-label="お名前" />);
		await settle();
		expect(areaOf()).toBeNull();
		withField.unmount();

		height.mockReturnValue(100);
		open(<p>内訳</p>);
		await settle();
		expect(areaOf()).toBeNull();
	});
	it("取り消せない操作の確認では、先に «戻る» に合う", async () => {
		const onConfirm = vi.fn();
		render(
			<ConfirmDialog
				isOpen
				onClose={() => {}}
				onConfirm={onConfirm}
				title="T1 を消す"
				body="元に戻せません"
				confirmLabel="消す"
			/>,
		);
		expect(screen.getByRole("alertdialog")).toHaveAccessibleDescription("元に戻せません");
		await userEvent.keyboard("{Enter}");
		expect(onConfirm).not.toHaveBeenCalled();
	});
});

describe("キーボードだけで使える", () => {
	it("タブは矢印で移り、1 つだけが選ばれる", async () => {
		const user = userEvent.setup();
		function Example() {
			const [value, setValue] = useState("a");
			return (
				<Tabs
					label="表示"
					value={value}
					onChange={setValue}
					items={[
						{ value: "a", label: "一覧" },
						{ value: "b", label: "図" },
					]}>
					中身 {value}
				</Tabs>
			);
		}
		render(<Example />);
		await user.click(screen.getByRole("tab", { name: "一覧" }));
		await user.keyboard("{ArrowRight}");
		expect(screen.getByRole("tab", { name: "図", selected: true })).toHaveFocus();
		expect(screen.getByRole("tabpanel")).toHaveTextContent("中身 b");
	});
	it("候補は矢印と Enter で選べる。日本語の変換を確定する Enter では選ばない", async () => {
		const user = userEvent.setup();
		const onSelect = vi.fn();
		function Example() {
			const [text, setText] = useState("");
			return (
				<Combobox
					label="お客様"
					text={text}
					onTextChange={setText}
					onSelect={onSelect}
					items={[
						{ value: "1", label: "弓削 沙織" },
						{ value: "2", label: "弓場 透" },
					]}
				/>
			);
		}
		render(<Example />);
		const input = screen.getByRole("combobox", { name: "お客様" });
		await user.type(input, "弓");
		expect(screen.getAllByRole("option")).toHaveLength(2);
		await user.keyboard("{ArrowDown}{ArrowDown}");
		expect(input).toHaveAttribute("aria-activedescendant", screen.getByRole("option", { name: "弓場 透" }).id);
		act(() => {
			input.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true, isComposing: true }));
		});
		expect(onSelect).not.toHaveBeenCalled();
		await user.keyboard("{Enter}");
		expect(onSelect).toHaveBeenCalledWith({ value: "2", label: "弓場 透" });
	});
	it("番号は、画面の数字でも外付けのキーボードでも打てる", async () => {
		const user = userEvent.setup();
		const seen: string[] = [];
		function Example() {
			const [value, setValue] = useState("");
			seen.push(value);
			return <PinPad label="番号" length={4} value={value} onChange={setValue} />;
		}
		render(<Example />);
		await user.click(screen.getByRole("button", { name: "7" }));
		await user.keyboard("12{Backspace}3");
		expect(seen.at(-1)).toBe("713");
		expect(screen.getByRole("status")).toHaveAccessibleName("番号 3/4");
	});
	it("いま開いている画面が、読み上げでも分かる", () => {
		render(
			<MemoryRouter>
				<LinkTabs
					label="台帳の見せ方"
					items={[
						{ to: "/a", label: "タイムライン", isActive: true },
						{ to: "/b", label: "リスト" },
					]}
				/>
			</MemoryRouter>,
		);
		const nav = screen.getByRole("navigation", { name: "台帳の見せ方" });
		expect(within(nav).getByRole("link", { name: "タイムライン" })).toHaveAttribute("aria-current", "page");
	});
});

describe("数と選択", () => {
	function Minutes({ onChange }: { onChange: (value: number) => void }) {
		const [value, setValue] = useState(120);
		return (
			<Stepper
				label="滞在"
				unit="分"
				min={15}
				max={600}
				step={15}
				value={value}
				onChange={(next) => {
					setValue(next);
					onChange(next);
				}}
			/>
		);
	}
	it("下限が 2 桁の欄にも、そのまま打てる", async () => {
		const user = userEvent.setup();
		const onChange = vi.fn();
		render(<Minutes onChange={onChange} />);
		const input = screen.getByRole("textbox", { name: "滞在" });
		await user.click(input);
		await user.keyboard("90");
		expect(onChange).toHaveBeenLastCalledWith(90);
		await user.clear(input);
		await user.type(input, "5");
		await user.tab();
		expect(input).toHaveValue("15");
	});
	it("1 つだけ選ぶ欄は、もう一度押しても «選んでいない» に戻らない", async () => {
		const onChange = vi.fn();
		render(<ChipGroup label="席" value="hall" onChange={onChange} options={[{ value: "hall", label: "ホール" }]} />);
		await userEvent.click(screen.getByRole("radio", { name: "ホール" }));
		expect(onChange).not.toHaveBeenCalled();
	});
});

describe("知らせ", () => {
	it("元に戻すは 1 回だけ効き、押すと消える", async () => {
		const onPress = vi.fn();
		render(<Toaster />);
		act(() => showToast({ message: "T6 に動かしました", action: { label: "元に戻す", onPress } }));
		await userEvent.click(screen.getByRole("button", { name: "元に戻す" }));
		expect(onPress).toHaveBeenCalledTimes(1);
		expect(screen.queryByText("T6 に動かしました")).toBeNull();
	});
	it("うまくいった知らせは自分で消え、失敗は閉じるまで残る", () => {
		vi.useFakeTimers();
		render(<Toaster />);
		act(() => showToast({ message: "保存しました" }));
		act(() => void vi.advanceTimersByTime(4_100));
		expect(screen.queryByText("保存しました")).toBeNull();
		act(() => showToast({ message: "送れませんでした", tone: "failed" }));
		act(() => void vi.advanceTimersByTime(60_000));
		expect(screen.getByRole("status")).toHaveTextContent("送れませんでした");
		vi.useRealTimers();
	});
	it("読み込めなかった理由を «店の回線» と «こちら側» で分けて言う", () => {
		const { rerender } = render(<ErrorState error={new ApiError({ kind: "offline" })} />);
		const offline = document.body.textContent;
		rerender(<ErrorState error={new ApiError({ kind: "server", status: 500 })} />);
		expect(document.body.textContent).not.toBe(offline);
	});
});
