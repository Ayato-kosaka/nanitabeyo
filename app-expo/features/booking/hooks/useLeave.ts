import { router, type Href } from "expo-router";
import { useCallback } from "react";
import { useHaptics } from "@/hooks/useHaptics";

/** 戻る。リンクで直接着地した人には戻る先が無いので、代わりの画面へ倒す（#1961 と同じ約束） */
export function useLeave(fallback: Href): () => void {
	const { lightImpact } = useHaptics();
	return useCallback(() => {
		lightImpact();
		if (router.canDismiss()) router.back();
		else router.replace(fallback);
		// eslint-disable-next-line react-hooks/exhaustive-deps -- 行き先は中身で比べる
	}, [lightImpact, JSON.stringify(fallback)]);
}
