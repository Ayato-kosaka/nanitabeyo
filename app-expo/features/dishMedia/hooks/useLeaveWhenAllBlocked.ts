import { router } from "expo-router";
import { useEffect } from "react";

import { useIsScreenFocusedSafely } from "@/hooks/useIsScreenFocusedSafely";
import i18n from "@/lib/i18n";

/**
 * 表示する投稿が、ブロックで 1 件も残らなくなったら、前の画面へ戻る（#2403）。
 * 下に重なっている画面は、前面に出たときに戻る。
 */
export function useLeaveWhenAllBlocked(isAllBlocked: boolean): void {
	const isFocused = useIsScreenFocusedSafely(true);
	useEffect(() => {
		if (!isAllBlocked || !isFocused) return;
		// #1404 canGoBack() はタブの履歴まで数えるため、URL で直接開いたときも true になる
		if (router.canDismiss()) router.back();
		else router.replace({ pathname: "/[locale]/(tabs)/search", params: { locale: i18n.locale } });
	}, [isAllBlocked, isFocused]);
}
