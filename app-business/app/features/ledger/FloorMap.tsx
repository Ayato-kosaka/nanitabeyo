import type { LedgerState } from "@shared/domain/ledger/types";
import { useLayoutEffect, useMemo, useRef, useState } from "react";
import { cx } from "../../lib/cx";
import { defineMessages, useT } from "../../lib/i18n";
import { formatTime } from "../../lib/time";
import { useSeatMoves, useUnsent } from "../../offline";
import { boundsOf, minutesUntil, placeOf, scaleFor, SOON_MINUTES, type FloorSeat, type FloorTable } from "./floor";
import { ledgerMessages } from "./messages";
import { cardClass, visualStatusOf, type VisualStatus } from "./statusStyle";
import { tableNames } from "./tableSet";
import { useStatusText } from "./useStatusText";

export const floorMessages = defineMessages(
	{
		map: "{area}の配置図",
		free: "空席",
		freeAllDay: "以降空席",
		left: "残り{n}分",
		over: "{n}分超過",
		until: "{time}まで",
		next: "次の予約 {time}",
		nextShort: "次 {time}",
		nextSoon: "次まで{n}分",
		seats: "{used}/{max}席",
		others: "ほか{n}組",
		blocked: "ブロック",
		tableLabel: "{table} {what}",
		areas: "エリア",
		now: "現在",
		at: "表示時刻",
		backToNow: "現在に戻す",
		freeCount: "空席 {n}卓",
		usedCount: "使用中 {n}卓",
		tableDay: "{table} の予約",
		tableDayEmpty: "この日の予約はありません",
		book: "この卓に予約を登録する",
		max: "{min}〜{max}名",
		unassignedHere: "未配席の予約",
		plannedNote: "{time} 時点の予定です",
	},
	{ free: "Open", left: "{n} min left", over: "{n} min over", now: "Now" },
);

/** «お名前 人数» 1 組ぶんの幅の目安 */
const NAME_WIDTH = 92;

/** 店の配置図。卓の形と位置は実物の比率。中は左上から «卓と人数・お名前・残り時間» の順に置く */
export function FloorMap({
	state,
	tables,
	areaName,
	atMs,
	isLive,
	nowMs,
	selectedId,
	onPress,
}: {
	state: LedgerState;
	/** この場所の卓だけ */
	tables: readonly FloorTable[];
	areaName: string;
	atMs: number;
	/** いまの様子か、時刻を動かして見ているか */
	isLive: boolean;
	nowMs: number;
	selectedId: string | null;
	onPress: (table: FloorTable) => void;
}) {
	const t = useT(floorMessages);
	const ref = useRef<HTMLDivElement>(null);
	const box = useBox(ref);
	const rows = useMemo(() => tables.map((item) => item.table), [tables]);
	const bounds = useMemo(() => boundsOf(rows), [rows]);
	const scale = box ? scaleFor(rows, box) : null;
	// 時刻が途中で切れる幅の卓が 1 つでもあれば、図の全体で短い語にそろえる
	const isShort = scale !== null && rows.some((table) => placeOf(table, bounds, scale).width < 118);
	return (
		<div
			ref={ref}
			role="region"
			aria-label={t("map", { area: areaName })}
			tabIndex={0}
			data-testid="floor-map"
			className="relative min-h-0 flex-1 overflow-auto overscroll-contain bg-canvas">
			{scale !== null && (
				<div className="relative" style={{ width: bounds.width * scale, height: bounds.height * scale }}>
					{tables.map((item) => (
						<TableShape
							key={item.table.id}
							state={state}
							item={item}
							atMs={atMs}
							isLive={isLive}
							isShort={isShort}
							nowMs={nowMs}
							isSelected={item.now.some((seat) => seat.reservation.id === selectedId)}
							onPress={onPress}
							style={placeOf(item.table, bounds, scale)}
						/>
					))}
				</div>
			)}
		</div>
	);
}

function TableShape({
	state,
	item,
	atMs,
	isLive,
	isShort,
	nowMs,
	isSelected,
	onPress,
	style,
}: {
	state: LedgerState;
	item: FloorTable;
	atMs: number;
	isLive: boolean;
	isShort: boolean;
	nowMs: number;
	isSelected: boolean;
	onPress: (table: FloorTable) => void;
	style: { left: number; top: number; width: number; height: number };
}) {
	const t = useT(floorMessages);
	const ledger = useT(ledgerMessages);
	const statusText = useStatusText();
	const unsent = useUnsent();
	const moves = useSeatMoves();
	const { table, now, next } = item;
	const time = (ms: number) => formatTime(ms, state.timeZone, state.settings.dayEndHour);
	const first = now[0];
	const visual = first && visualStatusOf(first.reservation, nowMs, state.settings);
	// 先の時刻を見ているときは、まだ来ていない組を «着席中» の色にしない
	const status: VisualStatus | null = first ? visual!.status : null;
	// 図の中は狭い。姓だけで分かる（全部の名前は押すと出る）
	const nameOf = ({ reservation }: FloorSeat) =>
		reservation.guestName?.split(/[\s　]/)[0] || ledger(reservation.source === "walk_in" ? "walkInShort" : "noName");
	const withParty = (seat: FloorSeat) => `${nameOf(seat)} ${ledger("party", { n: seat.reservation.partySize })}`;
	const remaining = first ? minutesUntil(first.endMs, atMs) : null;
	const untilNext = next ? minutesUntil(next.startMs, atMs) : null;
	const covers = now.reduce((sum, seat) => sum + seat.reservation.partySize, 0);
	const move = first && moves.find((other) => other.reservationId === first.reservation.id);
	const mark = first && unsent.get(first.reservation.id);
	const isWaiting = status === "confirmed" || status === "late" || status === "arrived";

	// 離れて見る端末でも読めるように、卓が大きいときは字も大きくする
	const isLarge = style.width >= 150 && style.height >= 100;
	const isRound = table.shape === "round";
	/** 同じ卓に、相席ではない 2 組が着席している。片方の退店が登録されていない */
	const isClashing = !table.isShared && now.length > 1;
	// 短い語にしたときも、読み上げには省略しない語を渡す
	const nextAt = (startMs: number, short = isShort) => t(short ? "nextShort" : "next", { time: time(startMs) });
	/** 右上に出す人数。相席の卓は、使用中の席の数 */
	const size = table.isShared
		? t("seats", { used: covers, max: table.maxParty })
		: first && ledger("party", { n: covers });
	const lines: { text: string; spoken?: string; isStrong?: boolean; isAlert?: boolean }[] = [];
	const push = (line: (typeof lines)[number] | false) => line && lines.push(line);
	if (item.blockedUntilMs !== null && !first) {
		lines.push({ text: item.blockReason || t("blocked") }, { text: t("until", { time: time(item.blockedUntilMs) }) });
	} else if (first) {
		// 横に長いカウンターには、入る組数までお名前を並べる
		const shown = Math.max(1, Math.min(now.length, Math.floor((style.width - 60) / NAME_WIDTH)));
		const others = now.length - shown;
		const named = (seat: FloorSeat) => (now.length > 1 ? withParty(seat) : nameOf(seat));
		push({ text: now.slice(0, shown).map(named).join("・"), isStrong: !table.isShared });
		push(others > 0 && { text: t("others", { n: others }), isStrong: isClashing, isAlert: isClashing });
		if (table.isShared || isClashing) {
			// 組ごとに残り時間が違うため、1 つの数字にまとめない
		} else if (move) {
			push({ text: ledger("movedFrom", { table: tableNames(state, move.from) || ledger("unassigned") }) });
		} else if (isLive && isWaiting) {
			const text = statusText(first.reservation, nowMs, state.settings);
			push({ text: status === "confirmed" ? `${time(first.reservation.startMs)} ${text}` : text });
		} else if (remaining! < 0) push({ text: t("over", { n: -remaining! }), isAlert: true });
		else push({ text: t("left", { n: remaining! }), isStrong: remaining! <= 15 });
	} else {
		push({ text: t("free") });
		if (next) {
			const isSoon = untilNext! <= SOON_MINUTES;
			push({
				text: isSoon ? t("nextSoon", { n: untilNext! }) : nextAt(next.startMs),
				spoken: isSoon ? undefined : nextAt(next.startMs, false),
				isStrong: isSoon,
			});
		}
	}
	return (
		<button
			type="button"
			data-table={table.id}
			data-state={first ? status : item.blockedUntilMs !== null ? "blocked" : "free"}
			aria-label={t("tableLabel", {
				table: table.name,
				what: [size, ...lines.map((line) => line.spoken ?? line.text)].filter(Boolean).join(" "),
			})}
			aria-pressed={isSelected}
			onClick={() => onPress(item)}
			style={{ ...style, rotate: table.rotation ? `${table.rotation}deg` : undefined }}
			className={cx(
				"absolute flex touch-manipulation flex-col gap-y-px overflow-hidden border-[1.5px] leading-tight",
				// 円卓は角が無いため、中央にそろえる
				isRound
					? "items-center justify-center rounded-full px-2 text-center"
					: cx("items-stretch rounded-m text-left", isLarge ? "px-3 py-2.5" : "px-2 py-1.5"),
				first
					? cardClass[status!]
					: item.blockedUntilMs !== null
						? "border-line bg-surface-3 text-ink-3"
						: "border-line-strong bg-surface text-ink-3",
				(isSelected || move) && "outline-2 outline-offset-1 outline-ink",
			)}>
			<span
				className={cx(
					"flex max-w-full items-baseline justify-between gap-x-1.5 leading-tight font-bold",
					isLarge ? "text-title" : "text-body",
					!first && "text-ink-2",
				)}>
				<span className="min-w-0 truncate">
					{table.name}
					{mark && <span className="ml-1 text-badge">{ledger(mark === "new" ? "unsentNew" : "unsentChanged")}</span>}
				</span>
				{size && <span className={cx("shrink-0", isLarge ? "text-section" : "text-note")}>{size}</span>}
			</span>
			{lines.map((line, index) => (
				<span
					key={index}
					className={cx(
						"max-w-full truncate leading-tight",
						isLarge ? "text-body" : "text-note",
						line.isStrong && "font-bold text-current",
						line.isAlert && "font-bold text-danger",
						line.isStrong && !line.isAlert && !first && "text-ink",
					)}>
					{line.text}
				</span>
			))}
		</button>
	);
}

function useBox(ref: React.RefObject<HTMLElement | null>) {
	const [box, setBox] = useState<{ width: number; height: number } | null>(null);
	useLayoutEffect(() => {
		const element = ref.current;
		if (!element) return;
		const measure = () => setBox({ width: element.clientWidth, height: element.clientHeight });
		measure();
		const observer = new ResizeObserver(measure);
		observer.observe(element);
		return () => observer.disconnect();
	}, [ref]);
	return box;
}
