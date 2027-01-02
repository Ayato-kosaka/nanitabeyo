import { useAuth } from "@/contexts/AuthProvider";
import { isGuestUser } from "@/lib/authGuest";

/**
 * 予約のお知らせに、メールアドレスが必要か。
 *
 * #2267 【設計】ログインしている利用者には、アプリの通知と「お知らせ」の一覧で届く。ログインしていない利用者には
 * どちらも使えないため、メールアドレスを必須とする。API も同じ条件で検査する（guest-booking/guest-contact.ts）。
 */
export function useNeedsEmail(): boolean {
	const { user } = useAuth();
	return isGuestUser(user);
}
