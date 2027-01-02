import { z } from "zod";
import type { LedgerActor, LedgerEvent, Reservation } from "../domain/ledger/types";
import type { UpcomingDay } from "./analytics";
import { dateSchema } from "./common";

/** `GET .../home`。date は変更履歴を見る営業日。省くと、店舗全体の新しい順になる */
export const homeInput = z.object({ date: dateSchema.optional() });
export type HomeInput = z.output<typeof homeInput>;

/** 予約 1 件の変更。1 回の操作につき 1 行 */
export type HomeChange = {
	id: string;
	kind: LedgerEvent["kind"];
	actor: Pick<LedgerActor, "kind" | "name">;
	occurredMs: number;
	/** 項目ごとの前後の値。予約そのものを足した記録（row）は入れない */
	changes: LedgerEvent["changes"];
	reservation: Pick<
		Reservation,
		"id" | "serviceDate" | "startMs" | "partySize" | "guestName" | "source" | "sourceMedia"
	> & {
		/** いまの卓の名称。配席を解除したあとに再び配席されていれば、その卓。未配席なら空 */
		tables: readonly string[];
	};
};

/** #2242 ホームのうち、端末の台帳（その日の写し）に入っていない値 */
export type StoreHome = {
	/** いまの営業日 */
	today: string;
	/** 今日からの 7 日の予約と、過去 4 週の同時点の平均 */
	upcoming: readonly UpcomingDay[];
	/** 直近 7 日の «なに食べよ» での表示。分析を見る権限が無い人と、店舗ページと結び付いていない店舗は null */
	discovery: {
		impressions: number;
		pageViews: number;
		/** 前の 7 日の表示。記録が足りなければ null */
		previousImpressions: number | null;
		/** 日ごとの表示。古い順 */
		days: readonly number[];
	} | null;
	changes: readonly HomeChange[];
	generatedMs: number;
};
