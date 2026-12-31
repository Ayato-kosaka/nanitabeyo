import { useIsFocused } from "@react-navigation/native";
import { router, usePathname } from "expo-router";
import { useEffect, useRef } from "react";
import { Platform } from "react-native";
import { useAuth } from "@/contexts/AuthProvider";
import { useLocale } from "@/hooks/useLocale";
import { isGuestUser } from "@/lib/authGuest";

/**
 * ブラウザの履歴のうち、ログインを求めた画面の 1 件。URL から直接開いた画面は、ブラウザの «戻る» で戻ると
 * 作り直される。作り直されても、もう一度ログインを求めずに 1 つ前へ戻れるように、画面の外に持つ。
 *
 * 画面のパスではなく履歴の 1 件で覚える。パスで覚えると、別の画面へ移った後に同じ画面を開いたときも、
 * 戻ってきたものとして 1 つ前へ戻ってしまう。
 */
let askedEntry: string | null = null;

/** ブラウザの履歴の、いまの 1 件。アプリでは画面が作り直されないため null を返す */
const currentEntry = (path: string): string | null =>
	// 開いた直後は、履歴がまだ前の画面を指している
	Platform.OS === "web" && window.location.pathname === path ? (window.history.state?.id ?? path) : null;

/**
 * ログインが必要な画面を表示してよい利用者の ID。表示できない間は null を返す。
 *
 * ログインしていない場合は、既存のログイン画面へ移り、終わるとこの画面へ戻る。
 * ログインせずに戻った場合は、leave で 1 つ前へ戻る。
 *
 * ログインは、この画面がログイン画面の下に残っている間に成立する。前面へ戻るまでは null を返す（記録のフォームは、
 * 描いた時点で写真の選択を始めるため）。一度表示した後は、上に別の画面を開いても返し続ける（入力を消さないため）。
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
		if (!isFocused || !isLoginNeeded) return;
		const entry = currentEntry(path);
		if (hasAsked.current || (entry !== null && entry === askedEntry)) {
			hasAsked.current = true;
			askedEntry = null;
			latestLeave.current();
			return;
		}
		hasAsked.current = true;
		askedEntry = entry;
		router.push({ pathname: "/[locale]/auth/login", params: { locale, next: path } });
	}, [isFocused, isLoginNeeded, locale, path]);

	const userId = isActive && user && !isGuest ? user.id : null;
	const hasOpened = useRef(false);
	if (userId && isFocused) hasOpened.current = true;
	return hasOpened.current ? userId : null;
}
