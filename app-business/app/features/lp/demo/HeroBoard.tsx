import { buildLanes, laneTops } from "../../ledger/geometry";
import { apply, initialBoard, movesBetween, NEW_NAME, reservationId } from "./board";
import { DemoBoard } from "./DemoBoard";

// 事前に HTML にするときに 1 回だけ計算する（この結果を画像にして置くと、席割りの規則を変えた日から古くなる）
const sample = apply(initialBoard(), "book", 1);
const moves = movesBetween(sample.before, sample.state);
const move = moves[0]!;
const { lanes } = buildLanes(sample.state);
const tops = laneTops(lanes);
const topOf = (table: string) => tops[lanes.findIndex((lane) => lane.table.name === table)]!;

/**
 * 予約の移動を 1 回だけ見せる。HTML には移動した後の状態を書いてあり、動きを減らす設定では最初からその状態を表示する。
 * JavaScript を使わないので、最初の表示を遅らせない。
 */
const MOTION = `@media (prefers-reduced-motion: no-preference) {
	[data-card="${move.reservationId}"] { animation: lp-move 0.3s var(--ease) 1.2s both }
	[data-card="${reservationId(`${NEW_NAME}:1`)}"] { animation: lp-book 0.3s var(--ease) 1.7s both }
}
@keyframes lp-move { from { transform: translateY(${topOf(move.from) - topOf(move.to)}px) } }
@keyframes lp-book { from { transform: translateX(32px); opacity: 0 } }`;

export function HeroBoard() {
	return (
		<figure className="max-w-[578px] min-w-0">
			<style dangerouslySetInnerHTML={{ __html: MOTION }} />
			<DemoBoard
				state={sample.state}
				moves={moves}
				slotWidth={24}
				label={`席割りの例。${move.name} 様（${move.partySize}名）の予約が ${move.from} から ${move.to} へ移動し、${move.from} に6名の予約が入っている`}
			/>
			<figcaption className="mt-3 text-note text-ink-3">
				6名の予約を登録した例。{move.from} の2名の予約を、空いている {move.to} へ変更し、6名の席を確保します。
			</figcaption>
		</figure>
	);
}
