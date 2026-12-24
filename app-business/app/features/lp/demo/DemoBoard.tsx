import type { LedgerState } from "@shared/domain/ledger/types";
import { useMemo, useRef } from "react";
import { cx } from "../../../lib/cx";
import { formatMinute } from "../../../lib/time";
import {
	axisWidth,
	buildAxis,
	buildLanes,
	CARD_HEIGHT,
	type CardItem,
	HEAD_HEIGHT,
	LABEL_WIDTH,
	laneHeight,
	laneTops,
	minuteAt,
	xOf,
	xOfMinute,
} from "../../ledger/geometry";
import { ReservationCard } from "../../ledger/ReservationCard";
import { visualStatusOf } from "../../ledger/statusStyle";
import { useMoveMotion } from "../../ledger/useMoveMotion";
import { NOW_MS, type DemoMove } from "./board";

/**
 * 見本の台帳のタイムライン。位置の計算・予約カード・移動の動きは製品と同じものを使う。
 * 見るだけの板なので、操作（ドラッグ・詳細を開く）は付けない。
 */
export function DemoBoard({
	state,
	moves,
	slotWidth,
	label,
	className,
}: {
	state: LedgerState;
	/** 直前の操作で卓が変わった予約。前の卓を予約カードに出す */
	moves: readonly DemoMove[];
	slotWidth: number;
	label: string;
	className?: string;
}) {
	const board = useRef<HTMLDivElement>(null);
	const dropped = useRef<string | null>(null);
	const axis = useMemo(() => buildAxis(state, slotWidth), [state, slotWidth]);
	const { lanes } = useMemo(() => buildLanes(state), [state]);
	const tops = useMemo(() => laneTops(lanes), [lanes]);
	const positions = useMemo(
		() =>
			lanes.flatMap((lane, index) =>
				lane.cards.map((card) => ({
					id: card.reservation.id,
					left: xOf(axis, card.startMs),
					top: tops[index]! + card.row * (CARD_HEIGHT + 4),
				})),
			),
		[axis, lanes, tops],
	);
	useMoveMotion(board, positions, String(slotWidth), dropped);
	const hours = Array.from(
		{ length: (axis.endMinute - axis.startMinute) / 60 },
		(_, index) => axis.startMinute + index * 60,
	);
	const movedFromOf = (item: CardItem) => moves.find((move) => move.reservationId === item.reservation.id)?.from;
	const cardOf = (item: CardItem) => (
		<ReservationCard
			key={item.reservation.id}
			reservation={item.reservation}
			{...visualStatusOf(item.reservation, NOW_MS, state.settings)}
			timeLabel={formatMinute(minuteAt(axis, item.startMs))}
			tableLabel=""
			left={LABEL_WIDTH + xOf(axis, item.startMs) + 1}
			top={4 + item.row * (CARD_HEIGHT + 4)}
			width={xOf(axis, item.endMs) - xOf(axis, item.startMs) - 2}
			movedFrom={movedFromOf(item)}
		/>
	);
	return (
		<div
			data-face="ledger"
			role="region"
			aria-label={label}
			tabIndex={0}
			className={cx(
				"overflow-x-auto rounded-l border border-line-strong bg-surface text-[15px] leading-body",
				className,
			)}>
			{/* 予約カードは製品と同じボタンだが、ここでは開く先が無い。押せるように見せない */}
			<div
				ref={board}
				inert
				className="relative"
				style={{ width: LABEL_WIDTH + axisWidth(axis), height: HEAD_HEIGHT + tops.at(-1)! }}>
				{hours.map((minute) => (
					<div
						key={minute}
						className="absolute inset-y-0 border-l border-grid-hour pt-2 pl-1 text-sub leading-tight font-semibold text-ink-3"
						style={{ left: LABEL_WIDTH + xOfMinute(axis, minute) }}>
						{formatMinute(minute)}
					</div>
				))}
				{lanes.map((lane, index) => (
					<div
						key={lane.table.id}
						className="absolute inset-x-0 border-t border-grid"
						style={{ top: HEAD_HEIGHT + tops[index]!, height: laneHeight(lane.rows) }}>
						<div className="sticky left-0 z-3 flex h-full w-24 items-center justify-between border-r border-grid-hour bg-surface px-2.5">
							<span className="font-bold">{lane.table.name}</span>
							<span className="text-sub text-ink-3">{lane.table.maxParty}名</span>
						</div>
						{lane.cards.map(cardOf)}
					</div>
				))}
			</div>
		</div>
	);
}
