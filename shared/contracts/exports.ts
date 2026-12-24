/**
 * #2194 店舗のデータの書き出し（`/v1/business/stores/:storeId/exports/...`）。
 *
 * 【設計】
 * - ファイルはサーバーに残さない。返事の CSV を画面で保存し、履歴（business.export_logs）にだけ残す。
 *   もう一度必要なら書き出し直す。古い顧客情報のファイルを預かり続けないため。
 * - だれの情報かが分かるもの（顧客・顧客の情報を含む予約）は `guest:export` の人だけ。理由は必須で、
 *   オーナーへ通知する。
 */
import { z } from "zod";
import type { BusinessPermission } from "../domain/permissions";
import { analyticsPeriodInput, MAX_ANALYTICS_DAYS } from "./analytics";
import { type Page, pageInput, textSchema } from "./common";

/** 種類ごとに API を分ける。求める権限と二段階認証が違うため（`POST .../exports/<kind>`） */
export const EXPORT_KINDS = ["reservations", "reservations_with_guests", "guests", "menus", "analytics"] as const;
export type ExportKind = (typeof EXPORT_KINDS)[number];
export const EXPORT_PERMISSIONS: Readonly<Record<ExportKind, BusinessPermission>> = {
	reservations: "analytics:read",
	reservations_with_guests: "guest:export",
	guests: "guest:export",
	menus: "menu:write",
	analytics: "analytics:read",
};
/** 期間を選ぶもの。ほかは、いまの全件 */
export const hasExportPeriod = (kind: ExportKind) => kind !== "guests" && kind !== "menus";
export const MAX_EXPORT_DAYS = MAX_ANALYTICS_DAYS;
/** 1 回に書き出せる行数。超えると 422 `EXPORT_TOO_LARGE`（details.maxRows） */
export const MAX_EXPORT_ROWS = { reservations: 10_000, guests: 50_000, menus: 10_000 } as const;

const reason = textSchema(500);
export const exportInput = z.object({ reason });
export const exportPeriodInput = z.intersection(analyticsPeriodInput, exportInput);
export type ExportFile = { csv: string; rowCount: number };

export type ExportRecord = {
	id: string;
	/** `all` と `audit` は会社の画面で書き出したもの */
	kind: "guests" | "reservations" | "menus" | "analytics" | "billing" | "payouts" | "audit" | "all";
	from: string | null;
	to: string | null;
	reason: string;
	rowCount: number;
	/** 書き出した人。会社から外れていれば null */
	memberName: string | null;
	createdMs: number;
};
/** `GET .../exports`。新しい順 */
export const exportHistoryInput = pageInput;
export type ExportHistory = Page<ExportRecord>;
