import type { Reservation } from "@shared/domain/ledger/types";
import { useCallback, useEffect, useRef, useState, type PointerEvent, type RefObject } from "react";
import { LABEL_WIDTH, HEAD_HEIGHT, laneAt, minuteOfX, msOfMinute, xOf, type Axis } from "./geometry";

/**
 * #2197 札を指で動かす。
 *
 * 【設計】
 * - 指に付いてくる札は React を通さず、フレームごとに transform だけを書き換える。React が動くのは
 *   «指している卓か時刻が変わったとき» だけ。300 枚を毎フレーム描き直すと iPad で遅れて付いてくる。
 * - 指では 0.3 秒押し続けてから、マウスでは少し引いた時点で持ち上げる。すぐ持ち上げると縦横に送れない。
 * - 横のずれは小さいうちは無視する。卓だけを変えたいときに、指のぶれで時刻が 15 分ずれるため。
 */
const HOLD_MS = 300;
const TOUCH_SLOP = 10;
const MOUSE_SLOP = 5;
const EDGE = 48;
const EDGE_SPEED = 14;
const RETURN_MS = 200;

export type DropTarget =
	| { kind: "table"; laneIndex: number; startMs: number; isSameTime: boolean }
	| { kind: "unassigned" };
export type Drag = {
	reservation: Reservation;
	width: number;
	target: DropTarget | null;
	/** 盤の右端に近い。札に添える文を左へ伸ばす */
	isNearRight: boolean;
};

type Board = {
	axis: Axis;
	tops: readonly number[];
	bandHeight: number;
	slotMinutes: number;
	findReservation: (id: string) => Reservation | undefined;
	canLift: (reservation: Reservation) => boolean;
	canRetime: (reservation: Reservation) => boolean;
	/** false を返すと、札は元の場所へ戻って見える */
	onDrop: (reservation: Reservation, target: DropTarget) => boolean;
};
type Press = {
	pointerId: number;
	isTouch: boolean;
	x: number;
	y: number;
	card: HTMLElement;
	id: string;
	timer: ReturnType<typeof setTimeout> | undefined;
};
type Lift = {
	reservation: Reservation;
	pointerId: number;
	grabX: number;
	grabY: number;
	originX: number;
	originY: number;
	/** 持ち上げたときの、盤の中での左端 */
	startLeft: number;
	x: number;
	y: number;
	isRetiming: boolean;
	target: DropTarget | null;
	frame: number;
};

/** 札に添える文の幅（Timeline の max-w と揃える） */
const NOTE_WIDTH = 320;
const isNearRight = (current: Lift) => current.x - current.grabX + NOTE_WIDTH > window.innerWidth;

const isSameTarget = (a: DropTarget | null, b: DropTarget | null) =>
	a === b ||
	(a !== null &&
		b !== null &&
		a.kind === b.kind &&
		(a.kind === "unassigned" || (b.kind === "table" && a.laneIndex === b.laneIndex && a.startMs === b.startMs)));

export function useCardDrag(scrollRef: RefObject<HTMLElement | null>, board: Board) {
	const latest = useRef(board);
	latest.current = board;
	const ghostRef = useRef<HTMLDivElement>(null);
	const press = useRef<Press | null>(null);
	const lift = useRef<Lift | null>(null);
	/** 動かした直後の click で、詳細が開かないようにする */
	const hasMoved = useRef(false);
	const [drag, setDrag] = useState<Drag | null>(null);

	const targetAt = useCallback(
		(current: Lift): DropTarget | null => {
			const scroll = scrollRef.current;
			if (!scroll) return null;
			const box = scroll.getBoundingClientRect();
			const { axis, tops, bandHeight, slotMinutes, canRetime } = latest.current;
			const y = current.y - box.top;
			if (current.x < box.left || current.x > box.right || y < HEAD_HEIGHT || current.y > box.bottom) return null;
			if (y < HEAD_HEIGHT + bandHeight) return { kind: "unassigned" };
			const laneY = y + scroll.scrollTop - HEAD_HEIGHT - bandHeight;
			if (laneY >= tops.at(-1)!) return null;
			const { startMs } = current.reservation;
			const left = current.x - current.grabX - box.left + scroll.scrollLeft - LABEL_WIDTH;
			if (Math.abs(left - current.startLeft) > Math.max(axis.slotWidth * 0.75, 28)) current.isRetiming = true;
			let nextMs = startMs;
			if (current.isRetiming && canRetime(current.reservation)) {
				const minute = minuteOfX(axis, left, slotMinutes);
				nextMs = msOfMinute(axis, Math.min(axis.endMinute - slotMinutes, Math.max(axis.startMinute, minute)));
			}
			return { kind: "table", laneIndex: laneAt(tops, laneY), startMs: nextMs, isSameTime: nextMs === startMs };
		},
		[scrollRef],
	);

	const finish = useCallback((shouldReturn: boolean) => {
		const current = lift.current;
		lift.current = null;
		if (!current) return;
		cancelAnimationFrame(current.frame);
		const ghost = ghostRef.current;
		const isStill = matchMedia("(prefers-reduced-motion: reduce)").matches;
		if (!shouldReturn || !ghost || isStill) {
			setDrag(null);
			return;
		}
		// 置けなかった札は、元の場所へ戻るところを見せる（消えると «どこへ行ったか» が分からない）
		ghost.style.transition = `transform ${RETURN_MS}ms ease-out`;
		ghost.style.transform = `translate3d(${current.originX}px, ${current.originY}px, 0)`;
		setDrag((drag_) => drag_ && { ...drag_, target: null });
		setTimeout(() => setDrag((drag_) => (lift.current ? drag_ : null)), RETURN_MS);
	}, []);

	const tick = useCallback(() => {
		const current = lift.current;
		const scroll = scrollRef.current;
		if (!current || !scroll) return;
		const box = scroll.getBoundingClientRect();
		const { bandHeight } = latest.current;
		const near = (position: number, start: number, end: number) =>
			position < start + EDGE ? -1 : position > end - EDGE ? 1 : 0;
		const isInside = current.y > box.top && current.x > box.left;
		if (isInside) {
			const dx = near(current.x, box.left + LABEL_WIDTH, box.right);
			// 卓未定の帯の上にいる間は送らない（帯へ落としたいのに下の卓が動く）
			const dy =
				current.y < box.top + HEAD_HEIGHT + bandHeight
					? 0
					: near(current.y, box.top + HEAD_HEIGHT + bandHeight - EDGE / 2, box.bottom);
			if (dx !== 0 || dy !== 0) scroll.scrollBy(dx * EDGE_SPEED, dy * EDGE_SPEED);
		}
		const ghost = ghostRef.current;
		if (ghost) ghost.style.transform = `translate3d(${current.x - current.grabX}px, ${current.y - current.grabY}px, 0)`;
		const target = targetAt(current);
		if (!isSameTarget(target, current.target)) {
			current.target = target;
			setDrag((drag_) => drag_ && { ...drag_, target, isNearRight: isNearRight(current) });
		}
		current.frame = requestAnimationFrame(tick);
	}, [scrollRef, targetAt]);

	const begin = useCallback(
		(from: Press) => {
			const reservation = latest.current.findReservation(from.id);
			const scroll = scrollRef.current;
			press.current = null;
			if (!reservation || !scroll || !latest.current.canLift(reservation)) return;
			const card = from.card.getBoundingClientRect();
			const box = scroll.getBoundingClientRect();
			hasMoved.current = true;
			navigator.vibrate?.(8);
			lift.current = {
				reservation,
				pointerId: from.pointerId,
				grabX: from.x - card.left,
				grabY: from.y - card.top,
				originX: card.left,
				originY: card.top,
				startLeft: card.left - box.left + scroll.scrollLeft - LABEL_WIDTH,
				x: from.x,
				y: from.y,
				isRetiming: false,
				target: null,
				frame: 0,
			};
			lift.current.target = targetAt(lift.current);
			setDrag({
				reservation,
				width: card.width,
				target: lift.current.target,
				isNearRight: isNearRight(lift.current),
			});
			lift.current.frame = requestAnimationFrame(tick);
		},
		[scrollRef, targetAt, tick],
	);

	useEffect(() => {
		const clearPress = () => {
			clearTimeout(press.current?.timer);
			press.current = null;
		};
		const onMove = (event: globalThis.PointerEvent) => {
			const pressed = press.current;
			if (pressed?.pointerId === event.pointerId) {
				const distance = Math.hypot(event.clientX - pressed.x, event.clientY - pressed.y);
				if (pressed.isTouch) {
					if (distance > TOUCH_SLOP) clearPress();
				} else if (distance > MOUSE_SLOP) begin(pressed);
			}
			if (lift.current?.pointerId !== event.pointerId) return;
			lift.current.x = event.clientX;
			lift.current.y = event.clientY;
		};
		const onUp = (event: globalThis.PointerEvent) => {
			clearPress();
			const current = lift.current;
			if (current?.pointerId !== event.pointerId) return;
			current.x = event.clientX;
			current.y = event.clientY;
			const target = targetAt(current);
			finish(!target || !latest.current.onDrop(current.reservation, target));
		};
		const onCancel = () => {
			clearPress();
			finish(true);
		};
		const onKeyDown = (event: KeyboardEvent) => {
			if (event.key !== "Escape" || !lift.current) return;
			// 後ろの詳細まで閉じない
			event.stopPropagation();
			finish(true);
		};
		// 持ち上げている間は、指の動きで画面が送られないようにする。passive のままだと止められない
		const onTouchMove = (event: TouchEvent) => {
			if (lift.current && event.cancelable) event.preventDefault();
		};
		const scroll = scrollRef.current;
		window.addEventListener("pointermove", onMove);
		window.addEventListener("pointerup", onUp);
		window.addEventListener("pointercancel", onCancel);
		window.addEventListener("keydown", onKeyDown, true);
		scroll?.addEventListener("touchmove", onTouchMove, { passive: false });
		return () => {
			window.removeEventListener("pointermove", onMove);
			window.removeEventListener("pointerup", onUp);
			window.removeEventListener("pointercancel", onCancel);
			window.removeEventListener("keydown", onKeyDown, true);
			scroll?.removeEventListener("touchmove", onTouchMove);
			clearPress();
			if (lift.current) cancelAnimationFrame(lift.current.frame);
			lift.current = null;
		};
	}, [begin, finish, scrollRef, targetAt]);

	const onPointerDown = useCallback(
		(event: PointerEvent) => {
			hasMoved.current = false;
			if (event.button !== 0 || lift.current) return;
			const card = (event.target as HTMLElement).closest<HTMLElement>("[data-card]");
			if (!card) return;
			const pressed: Press = {
				pointerId: event.pointerId,
				isTouch: event.pointerType !== "mouse",
				x: event.clientX,
				y: event.clientY,
				card,
				id: card.dataset.card!,
				timer: undefined,
			};
			press.current = pressed;
			if (pressed.isTouch) pressed.timer = setTimeout(() => press.current === pressed && begin(pressed), HOLD_MS);
		},
		[begin],
	);

	return {
		drag,
		ghostRef,
		handlers: {
			onPointerDown,
			onClickCapture: useCallback((event: { stopPropagation: () => void; preventDefault: () => void }) => {
				if (!hasMoved.current) return;
				hasMoved.current = false;
				event.stopPropagation();
				event.preventDefault();
			}, []),
			// Android は長押しで選択のメニューを出す
			onContextMenu: useCallback((event: { preventDefault: () => void }) => {
				if (press.current?.isTouch || lift.current) event.preventDefault();
			}, []),
		},
		/** 盤の中での札の左端（置く先の枠を描くため） */
		leftOf: useCallback((startMs: number) => xOf(latest.current.axis, startMs), []),
	};
}
