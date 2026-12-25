/**
 * #2194 お客様の情報の項目と、閲覧に必要な権限（正本）。表示・変更の両方がここを読む。
 *
 * 【設計】閲覧できない項目は、変更もできない。元の値が «未登録» と区別できない状態で保存すると、
 * 登録済みのアレルギーや連絡先を、内容を知らないまま上書きする。
 */
import type { Reservation } from "./ledger/types";
import type { BusinessPermission } from "./permissions";

type FieldTable = Partial<Readonly<Record<BusinessPermission, readonly string[]>>>;

/** 予約（キャンセル待ちも同じ名前） */
export const RESERVATION_GUEST_FIELDS = {
	"guest:read": ["guestId", "guestName"],
	"guest:read_contact": ["guestPhoneE164", "guestEmail"],
	"guest:read_sensitive": ["allergies", "guestRequest", "staffNote", "answers", "riskFlags"],
} as const satisfies Partial<Record<BusinessPermission, readonly (keyof Reservation)[]>>;
/** 顧客 */
export const GUEST_PROFILE_FIELDS = {
	"guest:read_contact": ["phoneE164", "email"],
	"guest:read_sensitive": ["allergies", "preferences", "note"],
} as const satisfies FieldTable;

type FieldOf<T extends FieldTable> = Extract<T[keyof T], readonly string[]>[number];

/** この権限では閲覧も変更もできない項目 */
export function hiddenFieldsOf<T extends FieldTable>(
	fields: T,
	permissions: ReadonlySet<BusinessPermission>,
): FieldOf<T>[] {
	return Object.entries(fields).flatMap(([permission, names]) =>
		permissions.has(permission as BusinessPermission) ? [] : [...(names ?? [])],
	) as FieldOf<T>[];
}
