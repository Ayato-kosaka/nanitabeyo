import { guestProblemOf } from "@shared/domain/guestBooking";
import type { ApiError } from "@/hooks/useAPICall";
import i18n from "@/lib/i18n";

const asApiError = (error: unknown): Partial<ApiError> => (typeof error === "object" && error !== null ? error : {});
export const errorCodeOf = (error: unknown): string | undefined => asApiError(error).errorCode;
export const isAborted = (error: unknown): boolean => asApiError(error).code === "aborted";
export const isNotFound = (error: unknown): boolean => asApiError(error).status === 404;

/** 失敗を客に見せる 1 文にする。次に何をすればよいかまで言う */
export function bookingProblem(error: unknown): string {
	const { code, status, errorCode } = asApiError(error);
	const reason = guestProblemOf(errorCode);
	if (reason) return i18n.t(`Booking.reason${reason}`);
	if (code === "network_error") return i18n.t("Booking.errorOffline");
	if (status === 429) return i18n.t("Booking.errorBusy");
	if (status !== undefined && status >= 500) return i18n.t("Booking.errorServer");
	return i18n.t("Booking.reasonOther");
}

/** 内容を読み込めない理由と、次に行うこと。予約の可否には触れない */
export function loadProblem(error: unknown): string {
	const { code, status } = asApiError(error);
	if (code === "network_error") return i18n.t("Booking.errorOffline");
	return i18n.t(status === 429 ? "Booking.errorBusy" : "Booking.errorServer");
}
