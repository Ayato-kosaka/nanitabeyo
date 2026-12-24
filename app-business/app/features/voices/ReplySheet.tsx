import { REPLY_MAX, type Voice } from "@shared/contracts/voices";
import { useState } from "react";
import { isApiError } from "../../lib/api";
import { useT } from "../../lib/i18n";
import { useStore } from "../../lib/store";
import { Button, ConfirmDialog, Field, FormStack, Notice, Sheet, showToast, Textarea } from "../../ui";
import { voiceMessages } from "./messages";
import { useVoiceActions } from "./useVoices";

/** 返信。公開する前に、お客様に出る形で 1 回見せる */
export function ReplySheet({ voice, onClose }: { voice: Voice; onClose: () => void }) {
	const t = useT(voiceMessages);
	const { store } = useStore();
	const { send, isBusy } = useVoiceActions();
	const [body, setBody] = useState(voice.reply?.body ?? "");
	const [isReviewing, setIsReviewing] = useState(false);
	const [isRemoving, setIsRemoving] = useState(false);
	const [error, setError] = useState<string | null>(null);
	const [isOutdated, setIsOutdated] = useState(false);
	const path = `/voices/${voice.kind}/${voice.id}/reply`;
	const publish = async () => {
		const result = await send("PUT", path, { body: body.trim(), ...(voice.reply && { lockNo: voice.reply.lockNo }) }, [
			"EDITED_BY_OTHERS",
		]);
		if (result.ok) {
			showToast({ message: t("replied") });
			return onClose();
		}
		setIsReviewing(false);
		if (isApiError(result.error) && result.error.code === "EDITED_BY_OTHERS") setIsOutdated(true);
	};
	const remove = async () => {
		setIsRemoving(false);
		if (!(await send("DELETE", path)).ok) return;
		showToast({ message: t("replyRemoved") });
		onClose();
	};
	return (
		<Sheet
			isOpen
			onClose={onClose}
			title={t("replyTitle")}
			footer={
				isReviewing ? (
					<>
						<Button onClick={() => setIsReviewing(false)}>{t("back")}</Button>
						<Button variant="primary" isBusy={isBusy} onClick={() => void publish()}>
							{t("publishReply")}
						</Button>
					</>
				) : (
					<>
						{voice.reply && (
							<Button variant="quiet" className="mr-auto text-danger" onClick={() => setIsRemoving(true)}>
								{t("removeReply")}
							</Button>
						)}
						<Button
							variant="primary"
							onClick={() => (body.trim() === "" ? setError(t("needReply")) : setIsReviewing(true))}>
							{t("confirmReply")}
						</Button>
					</>
				)
			}>
			<FormStack>
				{isOutdated && (
					<Notice tone="warn">
						{t("replyConflict")}
						{voice.reply && <span className="mt-1 block font-semibold">{voice.reply.body}</span>}
					</Notice>
				)}
				<blockquote className="border-l-2 border-line-strong pl-3 text-body text-ink-2">
					<p className="text-note font-semibold">{voice.authorName ?? t("noName")}</p>
					<p className="line-clamp-6 [overflow-wrap:anywhere] whitespace-pre-line">{voice.comment ?? t("noComment")}</p>
				</blockquote>
				{isReviewing ? (
					<section aria-label={t("replyPreview")} className="flex flex-col gap-1.5">
						<h3 className="text-body font-bold">{t("replyPreview")}</h3>
						<div className="rounded-m bg-surface-2 px-3.5 py-3">
							<p className="text-note font-semibold text-ink-2">{t("storeName", { name: store.name })}</p>
							<p className="text-body [overflow-wrap:anywhere] whitespace-pre-line">{body.trim()}</p>
						</div>
						<p className="text-note text-ink-3">{t("replyNote")}</p>
					</section>
				) : (
					<>
						<Field label={t("replyLabel")} hint={t("replyHint", { n: body.length, max: REPLY_MAX })} error={error}>
							<Textarea
								className="min-h-40"
								maxLength={REPLY_MAX}
								value={body}
								onChange={(event) => {
									setBody(event.target.value);
									setError(null);
								}}
							/>
						</Field>
						<p className="text-note text-ink-3">{t("replyNote")}</p>
					</>
				)}
			</FormStack>
			<ConfirmDialog
				isOpen={isRemoving}
				onClose={() => setIsRemoving(false)}
				onConfirm={() => void remove()}
				title={t("removeReplyTitle")}
				body={t("removeReplyBody")}
				confirmLabel={t("removeReply")}
			/>
		</Sheet>
	);
}
