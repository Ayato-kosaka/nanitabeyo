import type { LedgerState } from "@shared/domain/ledger/types";
import { cx } from "../../../lib/cx";
import { useT } from "../../../lib/i18n";
import { formatTime } from "../../../lib/time";
import { ledgerMessages } from "../messages";
import { useGuestLabel } from "../useGuestLabel";
import { useMoment } from "../useMoment";
import { labelOf, type ChangeLabel, type Split, type SplitCard } from "./changes";
import { kindMessages, seatingMessages } from "./messages";

const CARD = 44;
const GAP = 4;
/** 左右の表の間の、線を通す幅（%） */
const GUTTER = 7;
const HALF = (100 - GUTTER) / 2;
const HOUR = 60 * 60_000;

/** 線と枠の色。札には必ず言葉も入れる（色だけに頼らない） */
export const KIND_TONE: Record<ChangeLabel, { before: string; after: string; line: string; badge: string }> = {
	added: { before: "", after: "border-ok bg-ok-tint text-ok", line: "text-ok", badge: "border-ok bg-ok-tint text-ok" },
	moved: {
		before: "border-ink text-ink-2",
		after: "border-ink bg-surface text-ink",
		line: "text-ink",
		badge: "border-ink bg-surface text-ink",
	},
	retimed: {
		before: "border-ink text-ink-2",
		after: "border-ink bg-surface text-ink",
		line: "text-ink",
		badge: "border-ink bg-surface text-ink",
	},
	resized: {
		before: "border-ink text-ink-2",
		after: "border-ink bg-surface text-ink",
		line: "text-ink",
		badge: "border-ink bg-surface text-ink",
	},
	removed: {
		before: "border-danger text-danger",
		after: "",
		line: "text-danger",
		badge: "border-danger bg-danger-tint text-danger",
	},
	other_day: {
		before: "border-ink text-ink-2",
		after: "",
		line: "text-ink",
		badge: "border-ink bg-surface text-ink",
	},
	no_show: {
		before: "border-danger text-danger",
		after: "",
		line: "text-danger",
		badge: "border-danger bg-danger-tint text-danger",
	},
	deleted: {
		before: "border-danger text-danger",
		after: "",
		line: "text-danger",
		badge: "border-danger bg-danger-tint text-danger",
	},
	unassigned: {
		before: "border-warn-line text-warn",
		after: "border-warn-line bg-warn-tint text-warn",
		line: "text-warn-line",
		badge: "border-warn-line bg-warn-tint text-warn",
	},
};

/**
 * 前といまを左右に並べ、変わった札どうしを線でつなぐ。
 * 前は破線の枠、いまは塗った札。変わっていない予約は、空きの具合が分かるように薄く置く。
 */
export function SplitDiff({
	state,
	split,
	reviewedMs,
	selectedId,
	onSelect,
}: {
	state: LedgerState;
	split: Split;
	reviewedMs: number;
	selectedId: string | null;
	onSelect: (reservationId: string) => void;
}) {
	const t = useT(seatingMessages);
	const shared = useT(ledgerMessages);
	const time = (ms: number) => formatTime(ms, state.timeZone, state.settings.dayEndHour);
	const moment = useMoment(state);
	const span = split.endMs - split.startMs;
	const ratio = (ms: number) => Math.min(1, Math.max(0, (ms - split.startMs) / span));
	const heightOf = (rows: number) => rows * (CARD + GAP) + GAP;
	const tops = split.lanes.map((_, index) =>
		split.lanes.slice(0, index).reduce((sum, lane) => sum + heightOf(lane.rows), 0),
	);
	const height = split.lanes.reduce((sum, lane) => sum + heightOf(lane.rows), 0);
	const topOf = (card: SplitCard) => tops[card.laneIndex]! + GAP + card.row * (CARD + GAP);
	const hours = Array.from(
		{ length: Math.floor(split.endMs / HOUR) - Math.ceil(split.startMs / HOUR) + 1 },
		(_, index) => (Math.ceil(split.startMs / HOUR) + index) * HOUR,
	).filter((ms) => ms < split.endMs);
	const step = hours.length > 5 ? 2 : 1;
	const sides = [
		{ key: "before", left: 0, cards: split.before, title: t("before", { time: moment(reviewedMs) }) },
		{ key: "after", left: HALF + GUTTER, cards: split.after, title: t("after") },
	] as const;
	const links = split.before.flatMap((from) => {
		if (!from.kind) return [];
		const to = split.after.find((card) => card.reservationId === from.reservationId);
		const isFirst = split.before.find((card) => card.reservationId === from.reservationId) === from;
		return to && isFirst ? [{ from, to, kind: from.kind }] : [];
	});
	return (
		<div data-testid="seating-diff" className="flex rounded-m border border-line bg-surface">
			<div className="w-[76px] shrink-0 border-r border-line pt-12">
				{split.lanes.map(({ tableId, rows }) => (
					<div
						key={tableId ?? "loose"}
						style={{ height: heightOf(rows) }}
						className={cx(
							"flex items-center border-t border-line px-2 text-note leading-tight font-bold",
							tableId === null && "bg-warn-tint text-warn",
						)}>
						{tableId === null ? shared("unassigned") : state.tables[tableId]!.name}
					</div>
				))}
			</div>
			<div className="relative min-w-0 flex-1">
				<div className="relative h-12">
					{sides.map((side) => (
						<div key={side.key} className="absolute inset-y-0" style={{ left: `${side.left}%`, width: `${HALF}%` }}>
							<p className="px-1 pt-1 text-note font-bold">{side.title}</p>
							{hours
								.filter((_, index) => index % step === 0)
								.map((ms) => (
									<span
										key={ms}
										style={{ left: `${ratio(ms) * 100}%` }}
										className="absolute bottom-0.5 pl-1 text-sub text-ink-3">
										{time(ms)}
									</span>
								))}
						</div>
					))}
				</div>
				<div className="relative overflow-hidden" style={{ height }}>
					{/* 札の下を通す。名前の上に線が乗ると、取り消し線に見える */}
					<svg
						aria-hidden
						viewBox={`0 0 100 ${height}`}
						preserveAspectRatio="none"
						className="pointer-events-none absolute inset-0 size-full">
						{links.map(({ from, to, kind }) => {
							const x1 = ratio(from.endMs) * HALF;
							const x2 = HALF + GUTTER + ratio(to.startMs) * HALF;
							const y1 = topOf(from) + CARD / 2;
							const y2 = topOf(to) + CARD / 2;
							const isSelected = from.reservationId === selectedId;
							return (
								<path
									key={from.reservationId}
									d={`M ${x1} ${y1} L ${HALF} ${y1} C ${HALF + GUTTER / 2} ${y1}, ${HALF + GUTTER / 2} ${y2}, ${HALF + GUTTER} ${y2} L ${x2} ${y2}`}
									fill="none"
									stroke="currentColor"
									strokeWidth={isSelected ? 3 : 1.5}
									strokeDasharray={isSelected ? undefined : "5 4"}
									vectorEffect="non-scaling-stroke"
									className={cx(KIND_TONE[kind].line, selectedId !== null && !isSelected && "opacity-25")}
								/>
							);
						})}
					</svg>
					{sides.map((side) => (
						<div
							key={side.key}
							className="absolute inset-y-0 border-x border-line"
							style={{ left: `${side.left}%`, width: `${HALF}%` }}>
							{split.lanes.map(({ tableId }, index) => (
								<div
									key={tableId ?? "loose"}
									aria-hidden
									style={{ top: tops[index] }}
									className="absolute inset-x-0 border-t border-line"
								/>
							))}
							{hours.map((ms) => (
								<div
									key={ms}
									aria-hidden
									style={{ left: `${ratio(ms) * 100}%` }}
									className="absolute inset-y-0 w-px bg-grid"
								/>
							))}
							{side.cards.map((card) => (
								<DiffCard
									key={`${card.reservationId}-${card.laneIndex}`}
									state={state}
									card={card}
									side={side.key}
									top={topOf(card)}
									left={ratio(card.startMs)}
									right={ratio(card.endMs)}
									isSelected={card.reservationId === selectedId}
									isDimmed={selectedId !== null && card.reservationId !== selectedId}
									onSelect={onSelect}
								/>
							))}
						</div>
					))}
				</div>
			</div>
		</div>
	);
}

function DiffCard({
	state,
	card,
	side,
	top,
	left,
	right,
	isSelected,
	isDimmed,
	onSelect,
}: {
	state: LedgerState;
	card: SplitCard;
	side: "before" | "after";
	top: number;
	left: number;
	right: number;
	isSelected: boolean;
	isDimmed: boolean;
	onSelect: (reservationId: string) => void;
}) {
	const shared = useT(ledgerMessages);
	const kindText = useT(kindMessages);
	const guestLabel = useGuestLabel();
	const row = state.reservations[card.reservationId];
	const name = row ? guestLabel(row) : "";
	const style = {
		top,
		height: CARD,
		left: `${left * 100}%`,
		width: `calc(${(right - left) * 100}% - 2px)`,
	};
	const box = "absolute flex flex-col justify-center overflow-hidden rounded-s px-1.5 text-left whitespace-nowrap";
	if (!card.kind) {
		return (
			<div style={style} className={cx(box, "bg-surface-3 text-note text-ink-3")}>
				<span className="truncate">{name}</span>
			</div>
		);
	}
	const label = labelOf(card.kind, row);
	const tone = KIND_TONE[label];
	return (
		<button
			type="button"
			aria-pressed={isSelected}
			onClick={() => onSelect(card.reservationId)}
			style={style}
			className={cx(
				box,
				"border-[1.5px]",
				side === "before" ? cx("border-dashed bg-surface", tone.before) : tone.after,
				isSelected && "z-10 ring-2 ring-focus",
				isDimmed && "text-ink-3",
			)}>
			<span
				className={cx("truncate text-note font-bold", side === "before" && card.kind === "removed" && "line-through")}>
				{name}
			</span>
			<span className="truncate text-sub">
				{kindText(label)}
				{` ${shared("party", { n: card.partySize })}`}
			</span>
		</button>
	);
}
