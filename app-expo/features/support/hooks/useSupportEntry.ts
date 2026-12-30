import { useSyncExternalStore } from "react";
import { Platform } from "react-native";
import { useRewardsEnabled } from "@/features/rewards/hooks/useRewards";
import { supportEntryOf, type SupportEntry } from "@/features/support/lib/entry";
import { getRemoteConfig, subscribeRemoteConfig } from "@/lib/remoteConfig";

// 値が無いとき（配信中の設定に、まだこのキーが無い）は表示する
const isGuideShown = () => getRemoteConfig().v1_support_app_guide_enabled !== "false";

/** 応援の操作を押した後の行き先。応援を公開していない間は null */
export function useSupportEntry(): SupportEntry {
	const isEnabled = useRewardsEnabled();
	const isGuideOn = useSyncExternalStore(subscribeRemoteConfig, isGuideShown, () => true);
	return isEnabled ? supportEntryOf(Platform.OS, isGuideOn) : null;
}
