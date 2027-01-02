import { isApiError } from "../../lib/api";
import type { Translate } from "../../lib/i18n";
import { failureMessages } from "./messages";
import { UnreadableImageError } from "./upload";

type FailureKey = keyof (typeof failureMessages)["ja"];
const BY_CODE: Partial<Record<string, FailureKey>> = {
	IMAGE_UNREADABLE: "unreadable",
	IMAGE_TOO_LARGE: "tooLarge",
	PHOTO_STOPPED: "photoStopped",
	TOO_MANY_ROWS: "tooMany",
	STORE_NOT_LINKED: "notLinked",
	STORE_NOT_VERIFIED: "notVerified",
	EDITED_BY_OTHERS: "editedByOthers",
	SECTION_NAME_TAKEN: "sectionTaken",
	MENU_VIDEO_INVALID: "videoInvalid",
	CATEGORY_MISMATCH: "categoryMismatch",
	LINKED_BY_AUTHOR: "linkedByAuthor",
	MENU_NEEDS_CATEGORY: "needsCategory",
	DISH_CATEGORY_REQUIRED: "needsCategory",
	COURSE_IN_USE: "courseInUse",
	ALREADY_REGISTERED: "alreadyRegistered",
	PERMISSION_DENIED: "denied",
};
const BY_KIND: Partial<Record<string, FailureKey>> = {
	offline: "offline",
	timeout: "server",
	server: "server",
	maintenance: "server",
	rate_limited: "rateLimited",
	session_expired: "expired",
	forbidden: "denied",
	not_found: "gone",
};

/** 結果を別の文で示した後に続ける場合の言い換え。保存できなかったことを繰り返さない */
const NEXT: Partial<Record<FailureKey, FailureKey>> = {
	offline: "nextOffline",
	server: "nextRetry",
	unknown: "nextRetry",
};

/** 運営が掲載を停止した投稿を、追加しようとしたか。対応していない URL と、同じ code で返る */
export const isStoppedPost = (error: unknown): boolean =>
	isApiError(error) &&
	error.code === "VIDEO_NOT_SUPPORTED" &&
	(error.details as { reason?: string } | null)?.reason === "stopped";

function keyOf(error: unknown): FailureKey {
	if (error instanceof UnreadableImageError) return "unreadable";
	if (!isApiError(error)) return "unknown";
	if (isStoppedPost(error)) return "postStopped";
	return BY_CODE[error.code ?? ""] ?? BY_KIND[error.kind] ?? "unknown";
}
/** 料理・コース・写真の書き込みが断られた理由。«何が起きて、次に何をするか» の 1 文 */
export const failureText = (error: unknown, t: Translate<FailureKey>): string => t(keyOf(error));
/** できなかった操作の文（failed）に、次に行うことを続ける */
export function failureAfter(failed: string, error: unknown, t: Translate<FailureKey>): string {
	const key = keyOf(error);
	return t("failedThen", { failed, next: t(NEXT[key] ?? key) });
}
/** 確かめの窓を閉じただけ。失敗として見せない */
export const isCancelled = (error: unknown): boolean =>
	isApiError(error) && (error.kind === "aborted" || (error.code ?? "").startsWith("SECOND_FACTOR"));
