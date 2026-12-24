import type { LedgerState } from "@shared/domain/ledger/types";
import { useLayoutEffect, useMemo, useRef, useState } from "react";
import { cx } from "../../lib/cx";
import { defineMessages, useT } from "../../lib/i18n";
import { formatTime } from "../../lib/time";
import { useSeatMoves, useUnsent } from "../../offline";
import { boundsOf, minutesUntil, scaleFor, SOON_MINUTES, type FloorSeat, type FloorTable } from "./floor";
import { ledgerMessages } from "./messages";
import { cardClass, visualStatusOf, type VisualStatus } from "./statusStyle";
import { tableNames } from "./tableSet";
import { useStatusText } from "./useStatusText";

export const floorMessages = defineMessages(
	{
		map: "{area}の配置図",
		free: "空き",
		freeAllDay: "このあと空き",
		left: "あと{n}分",
		over: "{n}分超過",
		until: "{time}まで",
		next: "次 {time}",
		nextSoon: "次まで{n}分",
		seats: "{used}/{max}席",
		others: "ほか{n}組",
		blocked: "使えない",
		tableLabel: "{table} {what}",
		areas: "場所",
		now: "いま",
		at: "見る時刻",
		backToNow: "いまに戻す",
		freeCount: "空き {n}卓",
		usedCount: "使用中 {n}卓",
		tableDay: "{table} の予約",
		tableDayEmpty: "この日は、この卓の予約がありません",
		book: "この卓に予約を入れる",
		max: "{min}〜{max}名",
		unassignedHere: "卓が決まっていない組",
		plannedNote: "{time} の予定です",
	},
	{ free: "Open", left: "{n} min left", over: "{n} min over", now: "Now" },
);

/** 店の配置図。卓の形と位置は実物の比率。中は «卓・だれ・あと何分» の 3 行まで */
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
	return (
		<div
			ref={ref}
			role="region"
			aria-label={t("map", { area: areaName })}
			tabIndex={0}
			data-testid="floor-map"
			className="relative min-h-0 flex-1 overflow-auto overscroll-contain bg-canvas">
			{scale !== null && (
				<div className="relative mx-auto" style={{ width: bounds.width * scale, height: bounds.height * scale }}>
					{tables.map((item) => (
						<TableShape
							key={item.table.id}
							state={state}
							item={item}
							atMs={atMs}
							isLive={isLive}
							nowMs={nowMs}
							isSelected={item.now.some((seat) => seat.reservation.id === selectedId)}
							onPress={onPress}
							style={{
								left: (item.table.posX - bounds.left) * scale,
								top: (item.table.posY - bounds.top) * scale,
								width: item.table.width * scale,
								height: item.table.height * scale,
							}}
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
	nowMs,
	isSelected,
	onPress,
	style,
}: {
	state: LedgerState;
	item: FloorTable;
	atMs: number;
	isLive: boolean;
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
	// 先の時刻を見ているときは、まだ来ていない組を «来店中» の色にしない
	const status: VisualStatus | null = first ? visual!.status : null;
	const nameOf = (seat: FloorSeat) => {
		// 図の中は狭い。姓だけで分かる（全部の名前は押すと出る）
		const name = seat.reservation.guestName?.split(/[\s　]/)[0];
		return `${name || ledger("noName")} ${ledger("party", { n: seat.reservation.partySize })}`;
	};
	const remaining = first ? minutesUntil(first.endMs, atMs) : null;
	const untilNext = next ? minutesUntil(next.startMs, atMs) : null;
	const covers = now.reduce((sum, seat) => sum + seat.reservation.partySize, 0);
	const move = first && moves.find((other) => other.reservationId === first.reservation.id);
	const mark = first && unsent.get(first.reservation.id);
	const isWaiting = status === "confirmed" || status === "late" || status === "arrived";

	const lines: { text: string; isStrong?: boolean; isAlert?: boolean }[] = [];
	if (item.blockedUntilMs !== null && !first) {
		lines.push({ text: item.blockReason || t("blocked") }, { text: t("until", { time: time(item.blockedUntilMs) }) });
	} else if (table.isShared) {
		lines.push({ text: t("seats", { used: covers, max: table.maxParty }), isStrong: true });
		if (first) {
			lines.push({
				text: [nameOf(first), now.length > 1 && t("others", { n: now.length - 1 })].filter(Boolean).join(" "),
			});
		} else if (next) lines.push({ text: `${t("next", { time: time(next.startMs) })} ${nameOf(next)}` });
	} else if (first) {
		lines.push({ text: nameOf(first), isStrong: true });
		if (move)
			lines.push({ text: ledger("movedFrom", { table: tableNames(state, move.from) || ledger("unassigned") }) });
		else if (isLive && isWaiting) {
			const text = statusText(first.reservation, nowMs, state.settings);
			lines.push({ text: status === "confirmed" ? `${time(first.reservation.startMs)} ${text}` : text });
		} else if (remaining! < 0) lines.push({ text: t("over", { n: -remaining! }), isAlert: true });
		else lines.push({ text: t("left", { n: remaining! }), isStrong: remaining! <= 15 });
	} else {
		lines.push({ text: t("free") });
		if (next) {
			const isSoon = untilNext! <= SOON_MINUTES;
			lines.push({
				text: isSoon ? t("nextSoon", { n: untilNext! }) : t("next", { time: time(next.startMs) }),
				isStrong: isSoon,
			});
		}
	}
	return (
		<button
			type="button"
			data-table={table.id}
			data-state={first ? status : item.blockedUntilMs !== null ? "blocked" : "free"}
			aria-label={t("tableLabel", { table: table.name, what: lines.map((line) => line.text).join(" ") })}
			aria-pressed={isSelected}
			onClick={() => onPress(item)}
			style={{ ...style, rotate: table.rotation ? `${table.rotation}deg` : undefined }}
			className={cx(
				"absolute flex touch-manipulation items-center justify-center overflow-hidden border-[1.5px] px-1.5 text-center leading-tight",
				// 横に長いカウンターは、1 行に並べたほうが読める
				style.width > style.height * 3 ? "gap-3" : "flex-col",
				table.shape === "round" ? "rounded-full" : "rounded-m",
				first
					? cardClass[status!]
					: item.blockedUntilMs !== null
						? "border-line bg-surface-3 text-ink-3"
						: "border-line-strong bg-surface text-ink-3",
				(isSelected || move) && "outline-2 outline-offset-1 outline-ink",
			)}>
			<span className={cx("max-w-full truncate text-body leading-tight font-bold", !first && "text-ink-2")}>
				{table.name}
				{mark && <span className="ml-1 text-badge">{ledger(mark === "new" ? "unsentNew" : "unsentChanged")}</span>}
			</span>
			{lines.map((line, index) => (
				<span
					key={index}
					className={cx(
						"max-w-full truncate text-note leading-tight",
						line.isStrong && "font-bold text-current",
						line.isAlert && "font-bold text-danger",
						line.isStrong && !first && "text-ink",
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
