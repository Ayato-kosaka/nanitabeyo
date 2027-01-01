/**
 * #2194 取り込み（乗り換え・もう一度の上げ直し・取り消し）と書き出しの部品。画面と API の両方が同じものを使う。
 *
 * 【設計】使う順。**どの段も DB・時計・外部へ触らない**（いま・今日・いまいる客・ID は呼ぶ側が渡す）。
 *
 * ```
 * readTable（ファイル・貼り付け → 表）
 *   → guessColumns（列の当て推量）→ buildAiColumnRequest / applyAiColumns（自信の無い列だけ AI に聞く）
 *   → toColumnMap（店が決めた列）
 *   → convertGuests / convertReservations / convertMenus / convertHours（1 行ずつ直す）→ summarizeNotes（直す行だけ見せる）
 *   → planGuestImport / planReservationImport / planMenuImport / planHoursImport（足す・足し込む・飛ばす）
 *   → （API が DB へ流し、toPreviousRows と toAppliedRows を控えに残す）
 *   → planRevert（取り消し）
 * ```
 */
export * from "./allergens";
export * from "./columns";
export type { RowEdits } from "./convert";
export * from "./export";
export { IMPORT_FIELDS, IMPORT_KINDS, REQUIRED_FIELDS, type FieldDefinition, type ImportKind } from "./fields";
export { convertGuests, type GuestConvertOptions, type GuestRecord, type ImportedGuest } from "./guests";
export { convertHours, type HoursConvertOptions, type HoursDay, type ImportedHours } from "./hours";
export * from "./match";
export { convertMenus, type ImportedMenuItem, type MenuConvertOptions } from "./menus";
export { threeWay, type FieldChanges, type KeptField, type PreviousRow } from "./merge";
export * from "./notes";
export { parsePhones, phoneForExport } from "./phone";
export {
	lookupKeys,
	planGuestImport,
	toPreviousRows,
	type AskCandidate,
	type GuestChoice,
	type GuestPlanInput,
	type ImportPlan,
	type PlanAction,
	type PlanSummary,
	type SkipReason,
} from "./plan";
export * from "./planHours";
export * from "./planMenus";
export * from "./planReservations";
export * from "./read";
export { convertReservations, type ImportedReservation, type ReservationConvertOptions } from "./reservations";
export * from "./revert";
export { inheritSizeSlots, type SizeSlot } from "./sizes";
