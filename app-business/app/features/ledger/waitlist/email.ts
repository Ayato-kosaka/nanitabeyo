import type { WaitlistEntry } from "@shared/domain/ledger/types";

/**
 * 順番待ち・キャンセル待ちのお客様に、メールアドレスの登録があるか。
 * 連絡先を閲覧する権限が無い人には、アドレスが常に空で届き、代わりに登録の有無（hasEmail）が届く。どちらでも分からなければ null
 */
export const hasEmailOf = (
	{ guestEmail, hasEmail }: Pick<WaitlistEntry, "guestEmail" | "hasEmail">,
	canReadContact: boolean,
): boolean | null => guestEmail !== null || (hasEmail ?? (canReadContact ? false : null));
