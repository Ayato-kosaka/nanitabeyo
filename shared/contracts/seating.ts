/**
 * #2194 自動配席と締めの入出力。
 *
 * 【設計】卓の割り当て・移動・固定・締めは、すべて台帳の操作（`ledger.ts` の `POST .../mutations`）。
 * ここは «いまの状態と、前に確かめたときからの差分»«自動で何をしたか» を読む口と、組み直しを頼む口だけを持つ。
 */
import { z } from "zod";
import type { RejectReason } from "../domain/availability";
import type { SeatingApplyPlan } from "../domain/ledger/commands";
import type { SeatingChange } from "../domain/ledger/select";
import type { DayState, LedgerSettings } from "../domain/ledger/types";
import { dateSchema } from "./common";

export const seatingDayInput = z.object({ date: dateSchema });
export type SeatingDayInput = z.output<typeof seatingDayInput>;

/** 何が起きて組み直したか */
export const SEATING_TRIGGERS = ["booked", "changed", "removed", "manual"] as const;
export type SeatingTrigger = (typeof SEATING_TRIGGERS)[number];
/** `applied` 動かした / `no_change` 動かすものが無い / `stale` 同時に人が触り続けていて当てられなかった */
export const SEATING_RUN_STATUSES = ["applied", "no_change", "stale"] as const;

export type SeatingRun = {
	/** `applied` なら、この ID を batchId にして `batch.undo` を送ると 1 回で戻る */
	id: string;
	trigger: SeatingTrigger;
	status: (typeof SEATING_RUN_STATUSES)[number];
	moves: SeatingApplyPlan["moves"];
	/** 卓が決まらないまま残った組の数 */
	unassignedCount: number;
	durationMs: number | null;
	createdMs: number;
};

/** `GET /v1/business/stores/:storeId/seating/day`。締めの画面と、締めの前の知らせが読む */
export type SeatingDay = {
	date: string;
	state: DayState;
	/** 締めの時刻が来たとき、自動で固めるか、店長の確認を待つか */
	freezeMode: LedgerSettings["freezeMode"];
	/** 締めの時刻。休みの日は null */
	freezeMs: number | null;
	frozenMs: number | null;
	reviewedMs: number | null;
	/** 前に確かめたときから変わったところ */
	changes: readonly SeatingChange[];
	/** いま当てられる案。無ければ null。`POST .../mutations` に送れば当たる */
	proposal: SeatingApplyPlan | null;
	/** 案でも卓が決まらない組 */
	unplaced: readonly { reservationId: string; reason: RejectReason }[];
	lastRun: SeatingRun | null;
	/** 読んだ時点の台帳の番号 */
	seq: number;
};
/** `GET .../seating/runs`。新しい順に 50 件まで */
export type SeatingRuns = { items: readonly SeatingRun[] };
