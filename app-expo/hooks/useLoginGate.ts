import { useIsFocused } from "@react-navigation/native";
import { router, usePathname } from "expo-router";
import { useEffect, useRef } from "react";
import { useAuth } from "@/contexts/AuthProvider";
import { useLocale } from "@/hooks/useLocale";
import { isGuestUser } from "@/lib/authGuest";

/**
 * ログインを求めた画面のパス。URL から直接開いた画面は、ブラウザの «戻る» で戻ると作り直される。
 * 作り直されても、もう一度ログインを求めずに 1 つ前へ戻れるように、画面の外に持つ。
 */
let askedPath: string | null = null;

/**
 * ログインが必要な画面を表示してよい利用者の ID。表示できない間は null を返す。
 *
 * ログインしていない場合は、既存のログイン画面へ移り、終わるとこの画面へ戻る。
 * ログインせずに戻った場合は、leave で 1 つ前へ戻る。
 *
 * 【設計】ログイン画面は replace ではなく push で開く。ログイン画面は、履歴があれば 1 つ前へ戻るため、
 * replace で開くと、ログインの後にこの画面ではなく、その前の画面へ戻る。
 *
 * @param isActive false の間は、ログインを求めない
 */
export function useLoginGate(leave: () => void, isActive = true): string | null {
	const { user, isAuthResolved } = useAuth();
	const { locale } = useLocale();
	const isFocused = useIsFocused();
	const isGuest = isGuestUser(user);
	const isLoginNeeded = isActive && isAuthResolved && isGuest;
	// 移った後はログイン画面のパスに変わるため、開いたときのパスを使う
	const path = useRef(usePathname()).current;
	const hasAsked = useRef(false);
	const latestLeave = useRef(leave);
	latestLeave.current = leave;
	useEffect(() => {
		if (!isGuest) askedPath = null;
		if (!isFocused || !isLoginNeeded) return;
		if (hasAsked.current || askedPath === path) {
			hasAsked.current = true;
			askedPath = null;
			latestLeave.current();
			return;
		}
		hasAsked.current = true;
		askedPath = path;
		router.push({ pathname: "/[locale]/auth/login", params: { locale, next: path } });
	}, [isFocused, isGuest, isLoginNeeded, locale, path]);
	return isActive && user && !isGuest ? user.id : null;
}
