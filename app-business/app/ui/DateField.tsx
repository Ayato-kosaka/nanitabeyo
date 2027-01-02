import { CalendarDays, ChevronLeft, ChevronRight } from "lucide-react";
import { Popover } from "radix-ui";
import { useEffect, useRef, useState, type KeyboardEvent, type ReactNode } from "react";
import { cx } from "../lib/cx";
import { useLocale, useT } from "../lib/i18n";
import { addDays, dayOfWeek, formatDate, formatMinute, formatMonth, weekdayNames } from "../lib/time";
import { IconButton } from "./Button";
import { Select, type Option } from "./Choice";
import { filterButton } from "./FilterBar";
import { uiMessages } from "./messages";
import { CHOSEN } from "./surface";

const monthStart = (date: string) => `${date.slice(0, 7)}-01`;
const addMonths = (date: string, count: number) => {
	const [year, month] = date.split("-").map(Number);
	return new Date(Date.UTC(year!, month! - 1 + count, 1)).toISOString().slice(0, 10);
};

/** 1 か月分の升目。矢印キーで日を動かせる */
export function MonthGrid({
	value,
	today,
	onSelect,
	renderDay,
	isDisabled,
}: {
	value: string;
	today: string;
	onSelect: (date: string) => void;
	/** 日の下に足すもの（組数・満席など） */
	renderDay?: (date: string) => ReactNode;
	isDisabled?: (date: string) => boolean;
}) {
	const t = useT(uiMessages);
	const locale = useLocale();
	const [month, setMonth] = useState(monthStart(value));
	const [active, setActive] = useState(value);
	const gridRef = useRef<HTMLDivElement>(null);
	const shouldFocus = useRef(false);
	useEffect(() => {
		if (!shouldFocus.current) return;
		shouldFocus.current = false;
		gridRef.current?.querySelector<HTMLElement>(`[data-date="${active}"]`)?.focus();
	}, [active, month]);

	const first = addDays(month, -dayOfWeek(month));
	const days = Array.from({ length: 42 }, (_, index) => addDays(first, index));
	const move = (days_: number) => {
		const next = addDays(active, days_);
		shouldFocus.current = true;
		setActive(next);
		setMonth(monthStart(next));
	};
	const onKeyDown = (event: KeyboardEvent) => {
		const step = { ArrowLeft: -1, ArrowRight: 1, ArrowUp: -7, ArrowDown: 7 }[event.key];
		if (step === undefined) return;
		event.preventDefault();
		move(step);
	};
	return (
		<div className="flex flex-col gap-2">
			<div className="flex items-center justify-between">
				<IconButton label={t("previousMonth")} onClick={() => setMonth(addMonths(month, -1))}>
					<ChevronLeft aria-hidden className="size-5" />
				</IconButton>
				<p aria-live="polite" className="text-section font-bold">
					{formatMonth(month, locale)}
				</p>
				<IconButton label={t("nextMonth")} onClick={() => setMonth(addMonths(month, 1))}>
					<ChevronRight aria-hidden className="size-5" />
				</IconButton>
			</div>
			<div aria-hidden className="grid grid-cols-7 text-center text-sub font-semibold text-ink-3">
				{weekdayNames(locale).map((name) => (
					<span key={name}>{name}</span>
				))}
			</div>
			<div
				ref={gridRef}
				role="group"
				aria-label={formatMonth(month, locale)}
				className="grid grid-cols-7"
				onKeyDown={onKeyDown}>
				{days.map((date) => {
					const isOutside = !date.startsWith(month.slice(0, 7));
					const isSelected = date === value;
					return (
						<button
							key={date}
							type="button"
							data-date={date}
							tabIndex={date === active ? 0 : -1}
							disabled={isDisabled?.(date)}
							aria-label={formatDate(date, locale)}
							aria-pressed={isSelected}
							aria-current={date === today ? "date" : undefined}
							onClick={() => onSelect(date)}
							className={cx(
								"flex min-h-tap min-w-tap flex-col items-center justify-center rounded-m border border-transparent text-body",
								"hover-fine:bg-surface-2 disabled:text-ink-disabled",
								isOutside && !isSelected && "text-ink-3",
								isSelected && cx(CHOSEN, "border-link!"),
								date === today && !isSelected && "font-bold underline underline-offset-4",
							)}>
							{Number(date.slice(8))}
							{renderDay?.(date)}
						</button>
					);
				})}
			</div>
		</div>
	);
}

/** 日付。前の日・次の日へ 1 回で動け、遠い日は升目から選ぶ */
export function DateField({
	value,
	today,
	onChange,
	size = "m",
	isDisabled,
}: {
	value: string;
	today: string;
	onChange: (date: string) => void;
	/** s = 条件の行、title = 台帳の日付 */
	size?: "s" | "m" | "title";
	isDisabled?: (date: string) => boolean;
}) {
	const t = useT(uiMessages);
	const locale = useLocale();
	const [isOpen, setIsOpen] = useState(false);
	const isSmall = size === "s";
	const hasYear = value.slice(0, 4) !== today.slice(0, 4);
	const step = (label: string, days: number, icon: ReactNode) =>
		isSmall ? (
			<button
				type="button"
				aria-label={label}
				onClick={() => onChange(addDays(value, days))}
				className={cx(filterButton, "min-w-control-s justify-center px-0!")}>
				{icon}
			</button>
		) : (
			<IconButton label={label} onClick={() => onChange(addDays(value, days))}>
				{icon}
			</IconButton>
		);
	const arrow = { "aria-hidden": true, className: isSmall ? "size-4" : "size-5" } as const;
	return (
		<div className={cx("flex items-center", isSmall ? "gap-1.5 max-md:flex-1 max-md:flex-wrap" : "gap-0.5")}>
			{step(t("previousDay"), -1, <ChevronLeft {...arrow} />)}
			<Popover.Root open={isOpen} onOpenChange={setIsOpen}>
				<Popover.Trigger
					aria-label={`${formatDate(value, locale, today)} ${t("openCalendar")}`}
					className={
						isSmall
							? cx(filterButton, "justify-center font-medium max-md:flex-1")
							: cx(
									"inline-flex min-h-tap items-center gap-2 rounded-m px-2 whitespace-nowrap hover-fine:bg-surface-2",
									size === "title" ? "text-title font-bold" : "text-body font-semibold",
								)
					}>
					<CalendarDays
						aria-hidden
						strokeWidth={1.75}
						// 年まで書く日は、幅 360px で「本日」のボタンが切れるため、絵柄を省く
						className={cx("text-ink-3", isSmall ? "size-4" : "size-5", hasYear && "max-[23.75rem]:hidden")}
					/>
					{formatDate(value, locale, today)}
				</Popover.Trigger>
				<Popover.Portal>
					<Popover.Content
						align="start"
						sideOffset={6}
						collisionPadding={12}
						onOpenAutoFocus={(event) => {
							const day = (event.currentTarget as HTMLElement).querySelector<HTMLElement>(
								"[data-date][tabindex='0']:enabled",
							);
							if (!day) return;
							event.preventDefault();
							day.focus();
						}}
						className="z-50 w-[340px] rounded-l border border-line bg-surface p-3 shadow-e2">
						<MonthGrid
							value={value}
							today={today}
							isDisabled={isDisabled}
							onSelect={(date) => {
								onChange(date);
								setIsOpen(false);
							}}
						/>
					</Popover.Content>
				</Popover.Portal>
			</Popover.Root>
			{step(t("nextDay"), 1, <ChevronRight {...arrow} />)}
			{value !== today && (
				<button
					type="button"
					onClick={() => onChange(today)}
					className={
						isSmall
							? cx(filterButton, "shrink-0")
							: "min-h-tap min-w-tap shrink-0 rounded-m px-3 text-body font-semibold text-ink-2 hover-fine:bg-surface-2"
					}>
					{t("today")}
				</button>
			)}
		</div>
	);
}

/** 時刻。0:00 からの分で持つ（25:30 = 1530）。決まった刻みからだけ選ばせる */
export function TimeField({
	value,
	onChange,
	from,
	to,
	step = 15,
	notes,
	...rest
}: {
	value: number | null;
	onChange: (minute: number) => void;
	from: number;
	to: number;
	step?: number;
	/** 時刻ごとの添え書き（«満席» など）。その時刻は選べなくなる */
	notes?: ReadonlyMap<number, string>;
	"aria-label"?: string;
}) {
	const options: Option[] = [];
	for (let minute = from; minute <= to; minute += step) {
		options.push({ value: String(minute), label: formatMinute(minute), disabledReason: notes?.get(minute) });
	}
	// 刻みに合わない時刻（飛び込みの 18:37 など）も、開いた時に別の時刻へ化けさせない
	if (value !== null && !options.some((option) => option.value === String(value))) {
		options.push({ value: String(value), label: formatMinute(value) });
		options.sort((a, b) => Number(a.value) - Number(b.value));
	}
	return (
		<Select
			{...rest}
			options={options}
			value={value === null ? null : String(value)}
			onChange={(next) => onChange(Number(next))}
			className="min-w-28"
		/>
	);
}
