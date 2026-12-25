import { MAX_ANALYTICS_DAYS } from "@shared/contracts/analytics";
import { daysIn, type Span } from "@shared/domain/analytics";
import { addDays } from "@shared/domain/serviceDate";
import { DropdownMenu, Popover } from "radix-ui";
import { useState, type ReactNode } from "react";
import { useSearchParams } from "react-router";
import { cx } from "../../lib/cx";
import { useLocale, useT } from "../../lib/i18n";
import { MonthGrid, Triangle } from "../../ui";
import { spanText } from "./format";
import { analyticsMessages } from "./messages";
import { COMPARE_CHOICES, PERIOD_PRESETS, presetSpan, type CompareChoice, type Period } from "./period";

/**
 * #2242 条件の行。すべての条件を URL に持ち、再読み込みでも、リンクを渡しても、同じ画面が開く。
 * 既定の値は URL に書かない。
 */
export function useFilters() {
	const [params, setParams] = useSearchParams();
	const set = (values: Record<string, string | null | undefined>) =>
		setParams(
			(current) => {
				const next = new URLSearchParams(current);
				for (const [name, value] of Object.entries(values)) {
					if (value) next.set(name, value);
					else next.delete(name);
				}
				return next;
			},
			{ replace: true, preventScrollReset: true },
		);
	/** 決まった名前のうちの 1 つ。知らない値なら既定にする */
	const pick = <T extends string>(name: string, choices: readonly T[], usual: T): T =>
		choices.find((choice) => choice === params.get(name)) ?? usual;
	return { params, set, pick };
}
export type Filters = ReturnType<typeof useFilters>;

export const FilterBar = ({
	children,
	more,
	aside,
}: {
	/** 先頭の期間。スマートフォンでは 1 行目の全幅になる */
	children: ReactNode;
	more?: ReactNode;
	/** 右端の更新時刻と印刷・ダウンロード。スマートフォンでは出さない */
	aside: ReactNode;
}) => (
	<div className="flex flex-wrap items-center gap-2 py-4 max-md:px-4 max-md:py-3">
		<div className="max-md:w-full">{children}</div>
		{more && (
			<div className="contents max-md:-mx-4 max-md:-my-1 max-md:flex max-md:w-[calc(100%+2rem)] max-md:gap-2 max-md:overflow-x-auto max-md:px-4 max-md:py-1 max-md:[scrollbar-width:none]">
				{more}
			</div>
		)}
		<div className="ml-auto flex items-center gap-4 max-md:hidden">{aside}</div>
	</div>
);
export const Updated = ({ children }: { children: ReactNode }) => (
	<span className="text-sub whitespace-nowrap text-ink-3 max-lg:hidden">{children}</span>
);

const BUTTON =
	"relative inline-flex h-10 shrink-0 items-center gap-2 rounded-m border border-line-btn bg-surface px-3.5 text-data whitespace-nowrap text-ink after:absolute after:inset-x-0 after:-inset-y-0.5 hover-fine:border-ink-3 hover-fine:bg-quiet";
const MAIN = "max-md:h-tap max-md:w-full max-md:justify-between";
/** 見た目は 36px。指で押せる範囲は、上下に広げて 44px */
const COMPACT = "max-md:h-9 max-md:px-2.5 max-md:text-note max-md:after:-inset-y-1";
const MENU = "z-50 min-w-60 rounded-m bg-surface py-2 text-data shadow-e2";
const ITEM =
	"relative flex min-h-tap w-full cursor-pointer items-center justify-between gap-3 pr-4 pl-10 text-left outline-none data-[highlighted]:bg-surface-2";

function ButtonBody({ label, value }: { label?: string; value: string }) {
	return (
		<>
			{label && (
				<span className="flex items-center gap-2 text-ink-3">
					{label}
					<span aria-hidden className="h-3.5 w-px bg-line-strong" />
				</span>
			)}
			<strong>{value}</strong>
			<Triangle />
		</>
	);
}
const Check = () => (
	<svg aria-hidden viewBox="0 0 12 12" className="absolute left-3.5 size-3.5 text-ink">
		<path d="M1.500 6.500 4.500 9.500 10.500 2.500" fill="none" stroke="currentColor" strokeWidth="2" />
	</svg>
);

export type Choice<T extends string> = { value: T; label: string; note?: string };
/** «ラベル｜値» のボタンと、選択肢のメニュー。初期値から変えた条件は、地と枠で示す */
export function FilterMenu<T extends string>({
	label,
	value,
	shown,
	choices,
	isSet = false,
	onChange,
}: {
	label: string;
	value: T;
	/** ボタンに出す文字。省くと選択肢と同じ */
	shown?: string;
	choices: readonly Choice<T>[];
	isSet?: boolean;
	onChange: (value: T) => void;
}) {
	return (
		<DropdownMenu.Root modal={false}>
			<DropdownMenu.Trigger className={cx(BUTTON, COMPACT, isSet && "border-(--chart) bg-filter-on")}>
				<ButtonBody label={label} value={shown ?? choices.find((choice) => choice.value === value)?.label ?? ""} />
			</DropdownMenu.Trigger>
			<DropdownMenu.Portal>
				<DropdownMenu.Content align="start" sideOffset={4} collisionPadding={8} className={cx(MENU, "max-h-(--radix-dropdown-menu-content-available-height) overflow-y-auto")}>
					<DropdownMenu.RadioGroup value={value} onValueChange={(next) => onChange(next as T)}>
						{choices.map((choice) => (
							<DropdownMenu.RadioItem key={choice.value} value={choice.value} className={ITEM}>
								<DropdownMenu.ItemIndicator asChild>
									<span className="absolute inset-y-0 left-0 flex items-center">
										<Check />
									</span>
								</DropdownMenu.ItemIndicator>
								{choice.label}
								{choice.note && <span className="text-sub text-ink-3">{choice.note}</span>}
							</DropdownMenu.RadioItem>
						))}
					</DropdownMenu.RadioGroup>
				</DropdownMenu.Content>
			</DropdownMenu.Portal>
		</DropdownMenu.Root>
	);
}

/** 期間。名前のある 4 つと、日付の指定 */
export function PeriodMenu({
	today,
	value,
	onChange,
}: {
	today: string;
	value: Period;
	onChange: (values: Record<string, string | null>) => void;
}) {
	const t = useT(analyticsMessages);
	const locale = useLocale();
	const [isOpen, setIsOpen] = useState(false);
	return (
		<Popover.Root open={isOpen} onOpenChange={setIsOpen}>
			<Popover.Trigger className={cx(BUTTON, MAIN)}>
				<ButtonBody label={t(value.preset ?? "custom")} value={spanText(value, locale)} />
			</Popover.Trigger>
			<Popover.Portal>
				<Popover.Content align="start" sideOffset={4} collisionPadding={8} className={cx(MENU, "w-80")}>
					{PERIOD_PRESETS.map((preset) => {
						const span = presetSpan(preset, today);
						return (
							span && (
								<button
									key={preset}
									type="button"
									aria-pressed={value.preset === preset}
									className={cx(ITEM, "hover-fine:bg-surface-2 focus-visible:-outline-offset-2")}
									onClick={() => {
										onChange({ range: preset === "weeks4" ? null : preset, from: null, to: null });
										setIsOpen(false);
									}}>
									{value.preset === preset && <Check />}
									{t(preset)}
									<span className="text-sub text-ink-3">{spanText(span, locale)}</span>
								</button>
							)
						);
					})}
					<CustomSpan
						today={today}
						value={value}
						onApply={({ from, to }) => {
							onChange({ range: null, from, to });
							setIsOpen(false);
						}}
					/>
				</Popover.Content>
			</Popover.Portal>
		</Popover.Root>
	);
}

function CustomSpan({ today, value, onApply }: { today: string; value: Span; onApply: (span: Span) => void }) {
	const t = useT(analyticsMessages);
	const [draft, setDraft] = useState<Span>({ from: value.from, to: value.to });
	const yesterday = addDays(today, -1);
	const isOrdered = !!draft.from && !!draft.to && draft.from <= draft.to && draft.to <= yesterday;
	const isTooLong = isOrdered && daysIn(draft) > MAX_ANALYTICS_DAYS;
	return (
		<form
			className="mt-2 grid gap-2 border-t border-line px-4 pt-4 pb-2"
			onSubmit={(event) => {
				event.preventDefault();
				if (isOrdered && !isTooLong) onApply(draft);
			}}>
			{(["from", "to"] as const).map((name) => (
				<label key={name} className="flex items-center justify-between gap-3 text-sub text-ink-3">
					{t(name)}
					<input
						type="date"
						required
						max={yesterday}
						value={draft[name]}
						onChange={(event) => setDraft((now) => ({ ...now, [name]: event.target.value }))}
						className="h-10 rounded-m border border-line-btn bg-surface px-2 text-data text-ink pointer-coarse:h-11"
					/>
				</label>
			))}
			{isTooLong && (
				<p role="alert" className="text-sub text-bad">
					{t("tooLong")}
				</p>
			)}
			<button
				type="submit"
				disabled={!isOrdered || isTooLong}
				className="min-h-tap rounded-m border border-line-btn text-data font-bold hover-fine:bg-quiet disabled:text-ink-disabled">
				{t("apply")}
			</button>
		</form>
	);
}

/** 前へ・日付・次へ。日付を押すと、月の表から選べる */
export function DateStepper({
	label,
	calendarLabel,
	value,
	today,
	earlier,
	later,
	onEarlier,
	onLater,
	onPick,
	isDisabled,
}: {
	label: ReactNode;
	calendarLabel: string;
	value: string;
	today: string;
	earlier: string;
	later: string;
	onEarlier: () => void;
	/** これより先が無ければ省く */
	onLater?: () => void;
	onPick: (date: string) => void;
	isDisabled: (date: string) => boolean;
}) {
	const [isOpen, setIsOpen] = useState(false);
	return (
		<div className="inline-flex max-md:flex">
			<button type="button" aria-label={earlier} onClick={onEarlier} className={cx(BUTTON, STEP, "rounded-r-none")}>
				<Chevron className="-rotate-45" />
			</button>
			<Popover.Root open={isOpen} onOpenChange={setIsOpen}>
				<Popover.Trigger
					aria-label={calendarLabel}
					className={cx(BUTTON, "-ml-px justify-center rounded-none font-bold max-md:h-tap max-md:flex-1")}>
					{label}
				</Popover.Trigger>
				<Popover.Portal>
					<Popover.Content
						align="start"
						sideOffset={4}
						collisionPadding={8}
						className="z-50 w-[340px] rounded-m bg-surface p-3 shadow-e2">
						<MonthGrid
							value={value}
							today={today}
							isDisabled={isDisabled}
							onSelect={(date) => {
								onPick(date);
								setIsOpen(false);
							}}
						/>
					</Popover.Content>
				</Popover.Portal>
			</Popover.Root>
			<button
				type="button"
				aria-label={later}
				disabled={!onLater}
				onClick={onLater}
				className={cx(BUTTON, STEP, "-ml-px rounded-l-none disabled:cursor-default disabled:text-ink-disabled")}>
				<Chevron className="rotate-135" />
			</button>
		</div>
	);
}
const STEP = "px-[13px] max-md:h-tap";
const Chevron = ({ className }: { className: string }) => (
	<span aria-hidden className={cx("block size-2 border-t-2 border-l-2 border-current", className)} />
);

/** 比較の選択肢。画面によって «前期間» «前週» «前週同曜日» と呼び分ける */
export function CompareMenu({
	value,
	names,
	shown,
	onChange,
}: {
	value: CompareChoice;
	names: Record<CompareChoice, string>;
	shown?: string;
	onChange: (value: CompareChoice) => void;
}) {
	const t = useT(analyticsMessages);
	return (
		<FilterMenu
			label={t("compare")}
			value={value}
			shown={shown}
			choices={COMPARE_CHOICES.map((choice) => ({ value: choice, label: names[choice] }))}
			onChange={onChange}
		/>
	);
}
