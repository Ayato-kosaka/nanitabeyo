import type { VoiceTurnView } from "@shared/contracts/voice";
import { useState } from "react";
import { isApiError } from "../../lib/api";
import { useT } from "../../lib/i18n";
import { useStore } from "../../lib/store";
import { Button, Notice } from "../../ui";
import { voiceApi } from "./api";
import { Transcript } from "./call-parts";
import { voiceMessages } from "./messages";

/** お客様との実際の会話。押した人だけに、本人確認をしてから見せる（画面を閉じれば、また確認が要る） */
export function LockedTranscript({ callId }: { callId: string }) {
	const t = useT(voiceMessages);
	const { store, can } = useStore();
	const [turns, setTurns] = useState<readonly VoiceTurnView[] | null>(null);
	const [isBusy, setIsBusy] = useState(false);
	const [hasFailed, setHasFailed] = useState(false);
	if (turns) return <Transcript turns={turns} />;
	if (!can("voice:listen")) return <p className="text-body text-ink-3">{t("transcriptForbidden")}</p>;
	const open = async () => {
		setIsBusy(true);
		setHasFailed(false);
		try {
			setTurns((await voiceApi(store.id).transcript(callId)).turns);
		} catch (error) {
			// 本人確認の画面を自分で閉じたときは、失敗ではない
			const isLeft = isApiError(error) && (error.kind === "aborted" || !!error.code?.startsWith("SECOND_FACTOR"));
			setHasFailed(!isLeft);
		} finally {
			setIsBusy(false);
		}
	};
	return (
		<div className="flex flex-col items-start gap-3">
			<p className="text-body text-ink-2">{t("transcriptLocked")}</p>
			{hasFailed && (
				<div role="alert">
					<Notice tone="warn">{t("transcriptFailed")}</Notice>
				</div>
			)}
			<Button isBusy={isBusy} onClick={() => void open()}>
				{t("showTranscript")}
			</Button>
		</div>
	);
}
