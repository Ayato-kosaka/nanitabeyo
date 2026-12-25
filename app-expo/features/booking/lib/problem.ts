import { guestProblemOf } from "@shared/domain/guestBooking";
import type { ApiError } from "@/hooks/useAPICall";
import i18n from "@/lib/i18n";
import { isOffline } from "@/lib/isOffline";

const asApiError = (error: unknown): Partial<ApiError> => (typeof error === "object" && error !== null ? error : {});
export const errorCodeOf = (error: unknown): string | undefined => asApiError(error).errorCode;
export const isAborted = (error: unknown): boolean => asApiError(error).code === "aborted";
export const isNotFound = (error: unknown): boolean => asApiError(error).status === 404;

/** 対象が存在しない。ID の形が正しくない場合（400）も含む */
export const isMissing = (error: unknown): boolean => [400, 404].includes(asApiError(error).status ?? 0);

/** 失敗を客に見せる 1 文にする。次に何をすればよいかまで言う */
export function bookingProblem(error: unknown): string {
	const { status, errorCode } = asApiError(error);
	const reason = guestProblemOf(errorCode);
	if (reason) return i18n.t(`Booking.reason${reason}`);
	if (isOffline(error)) return i18n.t("Booking.errorOffline");
	if (status === 429) return i18n.t("Booking.errorBusy");
	// 0 は、時間内に応答が無かった場合
	if (status === 0 || (status !== undefined && status >= 500)) return i18n.t("Booking.errorServer");
	return i18n.t("Booking.reasonOther");
}
