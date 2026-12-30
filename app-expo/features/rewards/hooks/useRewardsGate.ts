import type { ExternalPathString } from "expo-router";
import { router, usePathname } from "expo-router";
import { useEffect, useRef, useSyncExternalStore } from "react";
import { useAuth } from "@/contexts/AuthProvider";
import { useRewardsEnabled } from "@/features/rewards/hooks/useRewards";
import { useLocale } from "@/hooks/useLocale";
import { isGuestUser } from "@/lib/authGuest";
import { getRemoteConfigSource, subscribeRemoteConfig } from "@/lib/remoteConfig";

const isSettled = () => getRemoteConfigSource() === "network";

/**
 * 報酬の画面を開いてよい利用者の ID。開けない間は null を返し、行き先があれば移る。
 *
 * - 公開していない: マイページへ移る。設定は描画の後に届くため、届くまでは移らずに待つ
 * - ログインしていない: 既存のログイン画面へ移り、終わるとこの画面へ戻る
 */
export function useRewardsGate(): string | null {
	const { user, isAuthResolved } = useAuth();
	const { locale } = useLocale();
	const isEnabled = useRewardsEnabled();
	const isClosed = useSyncExternalStore(subscribeRemoteConfig, isSettled, () => false) && !isEnabled;
	const isGuest = isGuestUser(user);
	const isLoginNeeded = isEnabled && isAuthResolved && isGuest;
	// 移った後はログイン画面のパスに変わるため、開いたときのパスを使う
	const path = useRef(usePathname()).current;
	useEffect(() => {
		if (isClosed) router.replace(`/${locale}/profile` as ExternalPathString);
		else if (isLoginNeeded) {
			router.replace({ pathname: "/[locale]/auth/login", params: { locale, next: path } });
		}
	}, [isClosed, isLoginNeeded, locale, path]);
	return isEnabled && user && !isGuest ? user.id : null;
}
