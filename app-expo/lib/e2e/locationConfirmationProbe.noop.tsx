import type { E2ELocationConfirmationProbe } from "./locationConfirmationProbe";

/**
 * 🚫 useE2ELocationConfirmationProbe の no-op 実装（本番・通常ビルド用）。
 * metro.config.js が E2E ビルド以外でこのファイルへ解決し直す。sentinel はここに置かない。
 */
const NOOP_PROBE: E2ELocationConfirmationProbe = { shownProps: () => ({}), element: null };

export function useE2ELocationConfirmationProbe(_testID: string): E2ELocationConfirmationProbe {
	return NOOP_PROBE;
}

// #1030 m-2 と同じく、impl とのシグネチャ乖離を typecheck で検出する（型のみの参照 = バンドルへは出ない）
import type * as Impl from "./locationConfirmationProbe";
const _probeSignatureCheck: (typeof Impl)["useE2ELocationConfirmationProbe"] = useE2ELocationConfirmationProbe;
void _probeSignatureCheck;
