import { addDays, dayOfWeek } from "@shared/domain/serviceDate";
import { CalendarDays } from "lucide-react";
import { useEffect, useRef, useState } from "react";
import { cx } from "../../lib/cx";
import { useLocale } from "../../lib/i18n";
import { weekdayNames } from "../../lib/time";
import { Button, Dialog, MonthGrid } from "../../ui";
import { Block } from "./Block";
import { useCalendar, type DayState, type PartyChoice } from "./api";
import { useGuestFormat, useGuestT } from "./format";

const STRIP_DAYS = 14;
/** 空いている日には何も書かない。書くのは «いつもと違う日» だけ */
const NOTE = { few: "dayFew", full: "dayFull", closed: "dayClosed", not_open: "dayNotOpen" } as const;
const canPick = (state: DayState | undefined) => state !== "closed" && state !== "not_open";

/** 2 週間ぶんを横に並べ、その先は暦から選ぶ */
export function DayPicker({
	storeKey,
	party,
	firstDate,
	lastDate,
	value,
	keepOpen,
	onChange,
}: {
	storeKey: string;
	party: PartyChoice;
	firstDate: string;
	lastDate: string;
	value: string | null;
	/** 満席・休みでも選べる日。変更の画面の «いまの予約の日»（自分の席があるので、空きが無くても動かせる） */
	keepOpen?: string;
	onChange: (date: string) => void;
}) {
	const t = useGuestT();
	const { date: dateText } = useGuestFormat();
	const locale = useLocale();
	const [isOpen, setIsOpen] = useState(false);
	const strip = useRef<HTMLDivElement>(null);

	const isFar = value !== null && value > addDays(firstDate, STRIP_DAYS - 1);
	const from = isFar ? addDays(value, -2) : firstDate;
	const lastOfStrip = addDays(from, STRIP_DAYS - 1);
	const to = lastOfStrip < lastDate ? lastOfStrip : lastDate;
	const { days } = useCalendar(storeKey, party, from, to);
	const all = useCalendar(storeKey, party, firstDate, lastDate, isOpen);
	const dates: string[] = [];
	for (let date = from; date <= to; date = addDays(date, 1)) dates.push(date);

	useEffect(() => {
		// 選んだ日が見えていなければ寄せる。縦には動かさない
		const chosen = strip.current?.querySelector<HTMLElement>("[aria-checked=true]");
		const box = strip.current;
		if (!chosen || !box) return;
		const left = chosen.offsetLeft - box.offsetLeft;
		if (left < box.scrollLeft || left + chosen.offsetWidth > box.scrollLeft + box.clientWidth) {
			box.scrollTo({ left: left - 16 });
		}
	}, [value, from]);

	const noteOf = (state: DayState | undefined) => (state && state !== "available" ? t(NOTE[state]) : "");
	const names = weekdayNames(locale);
	return (
		<Block
			title={t("date")}
			action={
				lastDate > to && (
					<Button
						variant="quiet"
						// 見出しの行の高さを変えない（押せる広さは残す）
						className="-my-2.5 -mr-4 text-ink-2"
						icon={<CalendarDays aria-hidden className="size-5" strokeWidth={1.75} />}
						onClick={() => setIsOpen(true)}>
						{t("otherDates")}
					</Button>
				)
			}>
			<div
				ref={strip}
				role="radiogroup"
				aria-label={t("date")}
				className="-mx-gutter flex gap-2 overflow-x-auto overscroll-x-contain px-gutter py-0.5 [scrollbar-width:none]">
				{dates.map((date) => {
					const state = days.get(date);
					const isChosen = date === value;
					const isFirstOfMonth = date.endsWith("-01") || date === from;
					return (
						<button
							key={date}
							type="button"
							role="radio"
							aria-checked={isChosen}
							aria-label={[dateText(date), noteOf(state)].filter(Boolean).join(" ")}
							disabled={date !== keepOpen && !canPick(state)}
							onClick={() => onChange(date)}
							className={cx(
								"flex min-h-[72px] w-[62px] shrink-0 flex-col items-center justify-center rounded-m border bg-surface px-1 py-1.5 leading-tight",
								isChosen ? "border-2 border-ink bg-surface-2" : "border-line-input hover-fine:bg-surface-2",
								"disabled:border-line disabled:bg-surface-2 disabled:text-ink-3 disabled:hover-fine:bg-surface-2",
							)}>
							<span className={cx("text-sub", isChosen ? "font-bold" : "text-ink-3")}>{names[dayOfWeek(date)]}</span>
							<span className={cx("text-section whitespace-nowrap", isChosen ? "font-bold" : "font-semibold")}>
								{isFirstOfMonth ? `${Number(date.slice(5, 7))}/${Number(date.slice(8))}` : Number(date.slice(8))}
							</span>
							{/* 出てくる前から場所を取っておく。後から入ると並びが跳ねる */}
							<span className={cx("min-h-[1.25em] text-center text-badge", state === "few" && "font-bold text-warn")}>
								{noteOf(state)}
							</span>
						</button>
					);
				})}
			</div>
			<Dialog isOpen={isOpen} onClose={() => setIsOpen(false)} title={t("date")}>
				<MonthGrid
					value={value ?? firstDate}
					today={firstDate}
					isDisabled={(date) =>
						date < firstDate || date > lastDate || (date !== keepOpen && !canPick(all.days.get(date)))
					}
					renderDay={(date) => {
						const state = all.days.get(date);
						return state === "few" || state === "full" ? (
							<span className="text-badge leading-tight whitespace-nowrap">{noteOf(state)}</span>
						) : null;
					}}
					onSelect={(date) => {
						onChange(date);
						setIsOpen(false);
					}}
				/>
			</Dialog>
		</Block>
	);
}
