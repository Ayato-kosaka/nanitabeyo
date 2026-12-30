import { useIsFocused } from "@react-navigation/native";
import { router, usePathname } from "expo-router";
import { useEffect, useRef, useSyncExternalStore } from "react";
import { useAuth } from "@/contexts/AuthProvider";
import { useRewardsEnabled } from "@/features/rewards/hooks/useRewards";
import { useLocale } from "@/hooks/useLocale";
import { isGuestUser } from "@/lib/authGuest";
import { getRemoteConfigSource, subscribeRemoteConfig } from "@/lib/remoteConfig";

const isSettled = () => getRemoteConfigSource() === "network";

/**
 * 応援と報酬の画面を表示してよい利用者の ID。表示できない間は null を返し、行き先へ移る。
 *
 * - 公開していない: leave で 1 つ前へ戻る。設定は描画の後に届くため、届くまでは移らずに待つ
 * - ログインしていない: 既存のログイン画面へ移り、終わるとこの画面へ戻る。ログインせずに戻った場合は、leave で 1 つ前へ戻る
 *
 * 【設計】ログイン画面は replace ではなく push で開く。ログイン画面は、履歴があれば 1 つ前へ戻るため、
 * replace で開くと、ログインの後にこの画面ではなく、その前の画面へ戻る。
 */
export function useRewardsGate(leave: () => void): string | null {
	const { user, isAuthResolved } = useAuth();
	const { locale } = useLocale();
	const isEnabled = useRewardsEnabled();
	const isClosed = useSyncExternalStore(subscribeRemoteConfig, isSettled, () => false) && !isEnabled;
	const isFocused = useIsFocused();
	const isGuest = isGuestUser(user);
	const isLoginNeeded = isEnabled && isAuthResolved && isGuest;
	// 移った後はログイン画面のパスに変わるため、開いたときのパスを使う
	const path = useRef(usePathname()).current;
	const hasAsked = useRef(false);
	const latestLeave = useRef(leave);
	latestLeave.current = leave;
	useEffect(() => {
		if (!isFocused || (!isClosed && !isLoginNeeded)) return;
		if (isClosed || hasAsked.current) {
			latestLeave.current();
			return;
		}
		hasAsked.current = true;
		router.push({ pathname: "/[locale]/auth/login", params: { locale, next: path } });
	}, [isClosed, isFocused, isLoginNeeded, locale, path]);
	return isEnabled && user && !isGuest ? user.id : null;
}
