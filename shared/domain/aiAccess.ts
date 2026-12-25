/**
 * #2281 店舗の担当者が接続した AI サービスに許す範囲（正本）。`business.ai_connections.scopes` に入る語と、店舗の権限への対応。
 *
 * 【設計】
 * - 範囲は 3 つに分け、お客様の連絡先・アレルギー・メモの閲覧だけを別にする（既定では許可しない）。
 *   予約の操作に不要な個人情報を、外部の会話の記録に残さないため。
 * - 実際に行える操作 = «本人の現在の権限» ∩ «選択した範囲» ∩ `PERMISSION_RULES[権限].ai`。
 *   呼び出しのたびに計算するため、役割が下がれば AI サービスの操作も同時に下がる。
 * - 設定の変更に対応する範囲は無い。AI サービスから設定を変更する道具を提供していないため。
 */
import { BUSINESS_PERMISSIONS, PERMISSION_RULES, type BusinessPermission } from "./permissions";

export const AI_SCOPES = ["reservations:read", "reservations:write", "guests:contact"] as const;
export type AiScope = (typeof AI_SCOPES)[number];
/** 接続の要求に範囲の指定が無いときと、同意の画面で最初に選択されているもの */
export const DEFAULT_AI_SCOPES: readonly AiScope[] = ["reservations:read", "reservations:write"];

export const AI_SCOPE_PERMISSIONS: Readonly<Record<AiScope, readonly BusinessPermission[]>> = {
	"reservations:read": ["reservation:read", "guest:read", "guest_payment:read"],
	"reservations:write": ["reservation:write", "reservation:cancel", "seating:write"],
	"guests:contact": ["guest:read_contact", "guest:read_sensitive"],
};

/** AI サービスに許してよい段階。`draft`（下書きまで）と `no` は、範囲に含まれていても許さない */
const USABLE_BY_AI: ReadonlySet<string> = new Set(["yes", "confirm", "consent"]);

export const isAiScope = (value: string): value is AiScope => (AI_SCOPES as readonly string[]).includes(value);

/** 接続した本人の権限のうち、AI サービスが使えるもの。知らない語は何もできない */
export function aiPermissions(
	memberPermissions: ReadonlySet<BusinessPermission>,
	scopes: readonly string[],
): Set<BusinessPermission> {
	const within = new Set(scopes.filter(isAiScope).flatMap((scope) => AI_SCOPE_PERMISSIONS[scope]));
	return new Set(
		BUSINESS_PERMISSIONS.filter(
			(permission) =>
				within.has(permission) &&
				memberPermissions.has(permission) &&
				USABLE_BY_AI.has(PERMISSION_RULES[permission].ai),
		),
	);
}
