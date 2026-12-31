import { useIsFocused } from "@react-navigation/native";
import { useEffect, useRef, useSyncExternalStore } from "react";
import { useRewardsEnabled } from "@/features/rewards/hooks/useRewards";
import { useLoginGate } from "@/hooks/useLoginGate";
import { isRemoteConfigSettled, subscribeRemoteConfig } from "@/lib/remoteConfig";

/**
 * 応援と報酬の画面を表示してよい利用者の ID。表示できない間は null を返し、行き先へ移る。
 *
 * - 公開していない: leave で 1 つ前へ戻る。設定は描画の後に届くため、届くか、取得に失敗するまでは移らずに待つ
 * - ログインしていない: `useLoginGate` のとおり
 */
export function useRewardsGate(leave: () => void): string | null {
	const isEnabled = useRewardsEnabled();
	const isClosed = useSyncExternalStore(subscribeRemoteConfig, isRemoteConfigSettled, () => false) && !isEnabled;
	const isFocused = useIsFocused();
	const latestLeave = useRef(leave);
	latestLeave.current = leave;
	useEffect(() => {
		if (isFocused && isClosed) latestLeave.current();
	}, [isClosed, isFocused]);
	return useLoginGate(leave, isEnabled);
}
