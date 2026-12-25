import { useEffect, useLayoutEffect, useRef, useState } from "react";
import { cx } from "../../../lib/cx";
import { ctaClass, subCtaClass } from "../parts";
import { LABEL_WIDTH } from "../../ledger/geometry";
import {
	apply,
	type DemoAction,
	type DemoStep,
	initialBoard,
	LOCKED_NAME,
	movesBetween,
	NEW_NAME,
	undo,
} from "./board";
import { DemoBoard } from "./DemoBoard";

const ACTIONS: readonly { action: DemoAction; label: string; done: string }[] = [
	{
		action: "book",
		label: "6名・19:00の予約を登録する",
		done: `「${NEW_NAME}」（6名・19:00）を登録しました。`,
	},
	{
		action: "delay",
		label: "加藤様の来店時刻を19:00に変更する",
		done: "加藤 健一 様（4名）の来店時刻を、18:30から19:00に変更しました。",
	},
];
const SLOTS = 20;
const MIN_SLOT_WIDTH = 24;
// disabled にすると、選択した直後にフォーカスが外れ、キーボードの操作が先頭へ戻る
const disabled = "aria-disabled:cursor-not-allowed aria-disabled:opacity-60";

/** 計測（public/lp-measure.js）へ渡す */
const record = (id: DemoAction | "undo") =>
	document.dispatchEvent(new CustomEvent("lp", { detail: { name: "demo_action", id } }));

export function DemoLedger() {
	const [start] = useState(initialBoard);
	const [steps, setSteps] = useState<readonly DemoStep[]>([]);
	const [turn, setTurn] = useState(1);
	const [isUndone, setIsUndone] = useState(false);
	// 事前に作った HTML では、いちばん狭い幅で描く。読み込んだあとに、画面の幅へ合わせる
	const [slotWidth, setSlotWidth] = useState(MIN_SLOT_WIDTH);
	const frame = useRef<HTMLDivElement>(null);
	const result = useRef<HTMLDivElement>(null);
	useLayoutEffect(() => {
		const element = frame.current;
		if (!element) return;
		const fit = () =>
			setSlotWidth(Math.max(MIN_SLOT_WIDTH, Math.floor((element.clientWidth - LABEL_WIDTH - 2) / SLOTS)));
		fit();
		const observer = new ResizeObserver(fit);
		observer.observe(element);
		return () => observer.disconnect();
	}, []);

	const last = steps.at(-1);
	const state = last?.state ?? start;
	const moves = last ? movesBetween(last.before, last.state) : [];
	const movedId = moves[0]?.reservationId;
	// 幅の狭い画面では、ボタンを選択した位置から台帳が見えない。結果の文と、卓が変わった予約を表示する
	useEffect(() => {
		const board = frame.current;
		if (turn === 1 || !board) return;
		const behavior = matchMedia("(prefers-reduced-motion: reduce)").matches ? "auto" : "smooth";
		if (board.getBoundingClientRect().bottom > innerHeight) result.current?.scrollIntoView({ behavior });
		const card = movedId && board.querySelector<HTMLElement>(`[data-card="${movedId}"]`);
		if (card) board.firstElementChild?.scrollTo({ left: card.offsetLeft - LABEL_WIDTH - MIN_SLOT_WIDTH, behavior });
	}, [turn, movedId]);
	const perform = (action: DemoAction) => {
		if (steps.some((step) => step.action === action)) return;
		record(action);
		setSteps([...steps, apply(state, action, turn)]);
		setTurn(turn + 1);
		setIsUndone(false);
	};
	const goBack = () => {
		if (!last) return;
		record("undo");
		const before = steps.slice(0, -1);
		const restored = undo(last, turn);
		// 1 つ前の操作の結果として表示を続ける。その操作で移動した予約の表示も戻る
		const previous = before.at(-1);
		setSteps(previous ? [...before.slice(0, -1), { ...previous, state: restored }] : []);
		setTurn(turn + 1);
		setIsUndone(true);
	};
	return (
		<div>
			<div className="flex flex-col gap-3 md:flex-row md:flex-wrap">
				{ACTIONS.map(({ action, label }, index) => (
					<button
						key={action}
						type="button"
						aria-disabled={steps.some((step) => step.action === action)}
						onClick={() => perform(action)}
						className={cx(index === 0 ? ctaClass : subCtaClass, disabled)}>
						{label}
					</button>
				))}
				<button type="button" aria-disabled={!last} onClick={goBack} className={cx(subCtaClass, disabled)}>
					元に戻す
				</button>
			</div>
			<div ref={result} role="status" className="mt-5 min-h-24 scroll-mt-4 rounded-l bg-canvas-alt px-4 py-3">
				{isUndone && <p className="font-bold">直前の操作を取り消し、席割りを元に戻しました。</p>}
				{!isUndone && !last && (
					<p>
						操作を選択してください。6名が座れる卓は T7 と T8 です。19:00は、T7 に2名の予約、T8
						に席を固定した6名の予約が入っています。
					</p>
				)}
				{!isUndone && last && (
					<>
						<p className="font-bold">{ACTIONS.find(({ action }) => action === last.action)?.done}</p>
						{moves.map((move) => (
							<p key={move.reservationId}>
								席を確保するため、{move.name} 様（{move.partySize}名）の卓を {move.from} から {move.to} に変更しました。
							</p>
						))}
						<p className="text-ink-2">
							そのほかの予約の卓は変更していません。席を固定した {LOCKED_NAME} 様の予約も、T8 のままです。
						</p>
					</>
				)}
			</div>
			<div ref={frame} className="mt-4">
				<DemoBoard
					state={state}
					moves={isUndone ? [] : moves}
					slotWidth={slotWidth}
					label="見本の台帳。金曜日の18:00から23:00までの、8卓の予約"
				/>
			</div>
		</div>
	);
}
