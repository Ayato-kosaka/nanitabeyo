import type { VoiceCall } from "@shared/contracts/voice";
import { useState } from "react";
import { useT } from "../../lib/i18n";
import { useStore } from "../../lib/store";
import { Button, ChipGroup, Field, showToast, Textarea } from "../../ui";
import { useRefreshVoice, voiceApi } from "./api";
import { voiceMessages } from "./messages";

/** 試したあとの感想。受け答えを直すときの手がかりにする */
export function RatingForm({ call }: { call: VoiceCall }) {
	const t = useT(voiceMessages);
	const { store } = useStore();
	const refresh = useRefreshVoice(store.id);
	const [rating, setRating] = useState(call.rating);
	const [note, setNote] = useState(call.ratingNote ?? "");
	const [isBusy, setIsBusy] = useState(false);
	const [hasFailed, setHasFailed] = useState(false);
	const save = async () => {
		setIsBusy(true);
		setHasFailed(false);
		try {
			await voiceApi(store.id).rate(call.id, { rating, note: note.trim() || null });
			await refresh();
			showToast({ message: t("rated") });
		} catch {
			setHasFailed(true);
		} finally {
			setIsBusy(false);
		}
	};
	return (
		<div className="flex flex-col gap-3">
			<ChipGroup
				label={t("rate")}
				value={rating}
				onChange={setRating}
				options={[
					{ value: "good", label: t("good") },
					{ value: "bad", label: t("bad") },
				]}
			/>
			{rating && (
				<>
					<Field label={t("note")} hint={t("noteHint")} error={hasFailed ? t("problemSend") : null} showOptional>
						<Textarea value={note} maxLength={1000} onChange={(event) => setNote(event.target.value)} />
					</Field>
					<div>
						<Button isBusy={isBusy} onClick={() => void save()}>
							{t("saveNote")}
						</Button>
					</div>
				</>
			)}
		</div>
	);
}
