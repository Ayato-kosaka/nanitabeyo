import { REPLY_MAX, type StoreReply, type VoiceComment } from "@shared/contracts/voices";
import { useRef, useState } from "react";
import { isApiError } from "../../lib/api";
import { useT } from "../../lib/i18n";
import { useStore } from "../../lib/store";
import { Button, ConfirmDialog, Field, FormStack, Notice, Sheet, showToast, Textarea } from "../../ui";
import { voiceMessages } from "./messages";
import { useVoiceActions, type ReplyVisibility } from "./useVoices";

/** 返信する相手。口コミへの返信は 1 件で、書き直しと削除ができる。コメントへの返信は、件数を制限しない */
export type ReplyTarget = {
	kind: "review" | "comment";
	id: string;
	authorName: string | null;
	text: string | null;
	reply: StoreReply | null;
};

/** 返信。保存する前に、お客様に表示する形で 1 回確認する。名義は常に店舗とする */
export function ReplySheet({
	target,
	visibility,
	onClose,
}: {
	target: ReplyTarget;
	visibility: ReplyVisibility;
	onClose: () => void;
}) {
	const t = useT(voiceMessages);
	const { store } = useStore();
	const { send, isBusy } = useVoiceActions();
	const { reply } = target;
	const [body, setBody] = useState(reply?.body ?? "");
	const [isReviewing, setIsReviewing] = useState(false);
	const [isRemoving, setIsRemoving] = useState(false);
	const [error, setError] = useState<string | null>(null);
	const [isOutdated, setIsOutdated] = useState(false);
	/** コメントへの返信の ID。同じ内容の送信し直しを 1 件として扱うため、内容を変えたときだけ作り直す */
	const replyId = useRef(crypto.randomUUID());
	const isReview = target.kind === "review";
	const path = `/voices/${target.kind}/${target.id}/reply`;
	const publish = async () => {
		const result = isReview
			? await send<StoreReply>("PUT", path, { body, ...(reply && { lockNo: reply.lockNo }) }, ["EDITED_BY_OTHERS"])
			: await send<VoiceComment>("POST", `/voices/comment/${target.id}/replies`, { id: replyId.current, body });
		if (result.ok) {
			// 口コミへの返信の応答には、お客様に表示しているかが入る
			const isShown = "isPublished" in result.data ? result.data.isPublished : visibility === "shown";
			showToast({
				message: t(isShown ? "replied" : visibility === "unknown" && !isReview ? "repliedUnknown" : "repliedHidden"),
			});
			return onClose();
		}
		setIsReviewing(false);
		if (isReview && isApiError(result.error) && result.error.code === "EDITED_BY_OTHERS") setIsOutdated(true);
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
			title={t(isReview ? "replyTitle" : "replyCommentTitle")}
			footer={
				isReviewing ? (
					<>
						<Button onClick={() => setIsReviewing(false)}>{t("back")}</Button>
						<Button variant="primary" isBusy={isBusy} onClick={() => void publish()}>
							{t(visibility === "shown" ? "publishReply" : "saveReply")}
						</Button>
					</>
				) : (
					<>
						{reply && (
							<Button variant="quiet" className="mr-auto text-danger!" onClick={() => setIsRemoving(true)}>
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
						{reply && <span className="mt-1 block font-semibold">{reply.body}</span>}
					</Notice>
				)}
				<blockquote className="border-l-2 border-line-strong pl-3 text-body text-ink-2">
					<p className="text-note font-semibold">{target.authorName ?? t("noName")}</p>
					<p className="line-clamp-6 [overflow-wrap:anywhere] whitespace-pre-line">{target.text ?? t("noComment")}</p>
				</blockquote>
				{isReviewing ? (
					<section aria-label={t("replyPreview")} className="flex flex-col gap-1.5">
						<h3 className="text-body font-bold">{t("replyPreview")}</h3>
						<div className="rounded-m bg-surface-2 px-3.5 py-3">
							<p className="text-note font-semibold text-ink-2">{t("storeName", { name: store.name })}</p>
							<p className="text-body [overflow-wrap:anywhere] whitespace-pre-line">{body}</p>
						</div>
					</section>
				) : (
					<Field
						label={t("replyAs", { name: store.name })}
						hint={t("replyHint", { n: body.length, max: REPLY_MAX })}
						error={error}>
						<Textarea
							className="min-h-40"
							maxLength={REPLY_MAX}
							value={body}
							onChange={(event) => {
								setBody(event.target.value);
								setError(null);
								replyId.current = crypto.randomUUID();
							}}
						/>
					</Field>
				)}
				<p className="text-note text-ink-3">
					{t(`replyNote_${visibility}`)}
					{t("replyPrivacy")}
				</p>
			</FormStack>
			<ConfirmDialog
				isOpen={isRemoving}
				onClose={() => setIsRemoving(false)}
				onConfirm={() => void remove()}
				title={t("removeReplyTitle")}
				body={t(reply?.isPublished ? "removeReplyBody" : "removeReplyBodyHidden")}
				confirmLabel={t("removeReply")}
			/>
		</Sheet>
	);
}
