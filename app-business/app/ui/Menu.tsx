import { Check } from "lucide-react";
import { DropdownMenu } from "radix-ui";
import type { ReactNode } from "react";
import { cx } from "../lib/cx";

export type MenuItem = {
	key: string;
	label: string;
	description?: ReactNode;
	icon?: ReactNode;
	onSelect: () => void;
	isDanger?: boolean;
	isChecked?: boolean;
	disabledReason?: string;
};

/** 押すと選択肢が出るボタンの右端に付ける三角 */
export const Triangle = ({ className }: { className?: string }) => (
	<svg aria-hidden viewBox="0 0 8 5" className={cx("h-[5px] w-2 shrink-0 text-ink-2", className)}>
		<path fill="currentColor" d="M0 0h8L4 5z" />
	</svg>
);

/** 押すと出る一覧（店の切替・その他の操作） */
export function Menu({
	trigger,
	label,
	groups,
	align = "start",
	side = "bottom",
}: {
	/** ボタン 1 つ。asChild で包むので、見た目はそのまま */
	trigger: ReactNode;
	label: string;
	groups: readonly {
		heading?: string;
		/** 1 つを選択する組。選択中の項目（isChecked）の先頭にチェックを表示し、読み上げにも選択中であることを伝える */
		isChoice?: boolean;
		items: readonly MenuItem[];
	}[];
	align?: "start" | "end";
	side?: "bottom" | "right" | "top";
}) {
	return (
		<DropdownMenu.Root>
			<DropdownMenu.Trigger asChild>{trigger}</DropdownMenu.Trigger>
			<DropdownMenu.Portal>
				<DropdownMenu.Content
					aria-label={label}
					align={align}
					side={side}
					sideOffset={6}
					collisionPadding={12}
					// 幅の上限は、開く向きを決める前から効かせる。折り返す前の高さで下に開くと、上に空きがあっても項目が隠れる
					className="z-50 max-h-(--radix-dropdown-menu-content-available-height) max-w-[var(--radix-dropdown-menu-content-available-width,calc(100vw-24px))] min-w-60 overflow-y-auto rounded-l border border-line bg-surface py-1.5 shadow-e2">
					{groups.map((group, index) => (
						<DropdownMenu.Group
							key={group.heading ?? index}
							className={cx(index > 0 && "mt-1.5 border-t border-line pt-1.5")}>
							{group.heading && (
								// 選択の組の説明は文になるため、狭い幅では句読点とかっこの位置で折り返す
								<DropdownMenu.Label
									className={cx("px-4 py-1.5 text-sub font-semibold text-ink-3", group.isChoice && "break-keep")}>
									{group.heading}
								</DropdownMenu.Label>
							)}
							{group.items.map((item) => (
								<DropdownMenu.Item
									key={item.key}
									disabled={item.disabledReason !== undefined}
									onSelect={item.onSelect}
									{...(group.isChoice && { role: "menuitemradio", "aria-checked": Boolean(item.isChecked) })}
									className={cx(
										"flex min-h-tap cursor-pointer items-center gap-3 px-4 py-2 text-body outline-none",
										"data-highlighted:bg-surface-2 data-disabled:text-ink-3",
										item.isDanger && "text-danger",
										item.isChecked && "font-bold",
									)}>
									{group.isChoice && (
										<Check aria-hidden className={cx("size-5 shrink-0 text-pick", !item.isChecked && "invisible")} />
									)}
									{item.icon}
									<span className="flex flex-1 flex-col">
										{item.label}
										{(item.disabledReason ?? item.description) && (
											<span className="text-note font-normal text-ink-3">
												{item.disabledReason ?? item.description}
											</span>
										)}
									</span>
									{item.isChecked && !group.isChoice && <span aria-hidden className="size-2 rounded-full bg-pick" />}
								</DropdownMenu.Item>
							))}
						</DropdownMenu.Group>
					))}
				</DropdownMenu.Content>
			</DropdownMenu.Portal>
		</DropdownMenu.Root>
	);
}
