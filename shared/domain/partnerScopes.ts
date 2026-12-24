/**
 * #2194 外部のシステムの鍵の範囲（正本）。`business.api_keys.scopes` に入る語と、店の権限への読み替え。
 *
 * 【設計】外向けの仕様書に出す語は、店の権限の名前と分ける。中の権限の名前や分け方を変えても、
 * つないでいる相手の鍵を作り直さずに済むようにするため。
 */
import type { BusinessPermission } from "./permissions";

export const PARTNER_SCOPES = [
	"reservations:read",
	"tables:write",
	"guest.phone:read",
	"guest.notes:read",
	"tickets:write",
	"embed:launch",
] as const;
export type PartnerScope = (typeof PARTNER_SCOPES)[number];

/** 空の行は店の権限ではない語（伝票を送る・台帳の画面を開く）。その口が `scopes` に入っているかを自分で見る */
export const SCOPE_PERMISSIONS: Readonly<Record<PartnerScope, readonly BusinessPermission[]>> = {
	"reservations:read": ["reservation:read", "guest:read"],
	"tables:write": ["seating:write"],
	"guest.phone:read": ["guest:read_contact"],
	"guest.notes:read": ["guest:read_sensitive"],
	"tickets:write": [],
	"embed:launch": [],
};

/** 知らない語は何もできない */
export const permissionsOfScopes = (scopes: readonly string[]): Set<BusinessPermission> =>
	new Set(PARTNER_SCOPES.filter((scope) => scopes.includes(scope)).flatMap((scope) => SCOPE_PERMISSIONS[scope]));
