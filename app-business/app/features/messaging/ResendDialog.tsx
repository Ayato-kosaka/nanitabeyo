import type { MessageList, MessageSettings, SendMessageInput } from "@shared/contracts/messaging";
import { isEmailLike } from "@shared/domain/guestBooking";
import { CALLBACK } from "@shared/domain/ledger/settled";
import type { LedgerState, Reservation } from "@shared/domain/ledger/types";
import { useState } from "react";
import { useT } from "../../lib/i18n";
import { useStore } from "../../lib/store";
import { useLedger, useLedgerDay, useToday } from "../../offline";
import { Button, Dialog, ErrorState, Field, FormStack, Input, showToast, SkeletonRows } from "../../ui";
import { useRead, useSend } from "../guests/request";
import { useLedgerActions } from "../ledger/useLedgerActions";
import { deliveryMessages, messageErrorMessages } from "./messages";
import { isNotDelivered } from "./MessageStatus";
import { isFirstMail, type PreviousMessage, resendKindOf } from "./resendable";

/** 宛先を確認・修正して、現在の予約の内容で通知を再送信する。予約の画面・受付箱・送信履歴で同じものを使う */
export function ResendDialog({
	reservationId,
	serviceDate,
	previous,
	inboxId,
	onClose,
}: {
	reservationId: string;
	serviceDate: string;
	previous: PreviousMessage | null;
	/** 受付箱から開いたときの項目。送信できたら対応済みにする */
	inboxId?: string;
	onClose: () => void;
}) {
	const t = useT(deliveryMessages);
	const ledger = useLedger();
	// ほかの日の予約は、その日の台帳を読んでから宛先を表示する
	const { state, error } = useLedgerDay(serviceDate);
	const row = state?.reservations[reservationId];
	if (state && row) return <ResendForm {...{ state, row, previous, inboxId, onClose }} />;
	return (
		<Dialog isOpen onClose={onClose} title={titleOf(t, previous, false)}>
			{state ? (
				<p className="text-body">{t("gone")}</p>
			) : error ? (
				<ErrorState error={error} onRetry={() => void ledger.load(serviceDate)} />
			) : (
				<SkeletonRows count={3} />
			)}
		</Dialog>
	);
}

const titleOf = (
	t: (key: "fix" | "resend" | "send" | "sendFirst") => string,
	previous: PreviousMessage | null,
	hasNoEmail: boolean,
) => t(hasNoEmail ? "sendFirst" : isFirstMail(previous) ? "send" : isNotDelivered(previous!) ? "fix" : "resend");

function ResendForm({
	state,
	row,
	previous,
	inboxId,
	onClose,
}: {
	state: LedgerState;
	row: Reservation;
	previous: PreviousMessage | null;
	inboxId?: string;
	onClose: () => void;
}) {
	const t = useT(deliveryMessages);
	const reason = useT(messageErrorMessages);
	const { can, isDemo } = useStore();
	const { send, isBusy } = useSend("messages");
	const { run } = useLedgerActions(useToday());
	const settings = useRead<MessageSettings>("messages", "/messages/templates");
	// 顧客と結び付いた予約では、顧客の情報の連絡先も更新する
	const canEdit = can("guest:read_contact") && (row.guestId === null || can("guest:write"));
	const [draft, setDraft] = useState(() => ({
		email: row.guestEmail ?? "",
		// 同じ内容の二度押しは 1 通。宛先を修正したら、別の送信として扱う
		requestId: crypto.randomUUID() as string,
	}));
	const [isTried, setIsTried] = useState(false);
	const email = draft.email.trim().toLowerCase();
	const problem = isEmailLike(email) ? null : t("badEmail");
	const isPractice = settings.data?.isPractice ?? false;

	const submit = async () => {
		setIsTried(true);
		if (canEdit && problem) return;
		const input: SendMessageInput = {
			reservationId: row.id,
			requestId: draft.requestId,
			...resendKindOf(row.status === "confirmed" ? previous?.kind : null),
			...(canEdit && email !== row.guestEmail?.toLowerCase() && { contact: { email } }),
		};
		const sent = await send<MessageList>("POST", "/messages/send", input);
		if (!sent.ok) return;
		const isRecordOnly = sent.data.items[0]?.isPractice ?? isPractice;
		showToast({ message: t(isRecordOnly ? "sentPractice" : "sent") });
		onClose();
		// 実際に送信したときだけ、受付箱の未達の項目を対応済みにする。記録だけのときは、電話での連絡がまだ必要になる
		if (isRecordOnly && !isDemo) return;
		const failed = Object.values(state.inbox).filter(
			(item) =>
				item.kind === "delivery_failed" &&
				item.payload.code !== CALLBACK &&
				item.reservationId === row.id &&
				item.status === "open",
		);
		for (const id of new Set([...(inboxId ? [inboxId] : []), ...failed.map((item) => item.id)])) {
			void run({ type: "inbox.resolve", id });
		}
	};
	return (
		<Dialog
			isOpen
			onClose={onClose}
			title={titleOf(t, previous, canEdit && row.guestEmail === null)}
			footer={
				<Button variant="primary" isBusy={isBusy} onClick={() => void submit()}>
					{t(isFirstMail(previous) ? "send" : "resend")}
				</Button>
			}>
			<form
				noValidate
				onSubmit={(event) => {
					event.preventDefault();
					void submit();
				}}>
				<FormStack>
					<div className="flex flex-col gap-1">
						<p className="text-body">
							{t(previous?.kind === "reminder" && row.status === "confirmed" ? "dialogBodyReminder" : "dialogBody")}
						</p>
						{previous?.recipient && (
							<p className="text-note text-ink-3 [overflow-wrap:anywhere]">
								{previous.error
									? t("previousReason", { to: previous.recipient, reason: reason(previous.error) })
									: t("previous", { to: previous.recipient })}
							</p>
						)}
					</div>
					{canEdit ? (
						<Field
							label={t("emailTo")}
							hint={t(row.guestId ? "willSaveGuest" : "willSave")}
							error={isTried ? problem : null}>
							<Input
								type="email"
								inputMode="email"
								autoComplete="off"
								autoCapitalize="none"
								maxLength={254}
								value={draft.email}
								onChange={(event) => setDraft({ email: event.target.value, requestId: crypto.randomUUID() })}
							/>
						</Field>
					) : (
						<p className="text-body text-ink-2">{t("noEdit")}</p>
					)}
					{isPractice && <p className="text-note font-semibold text-warn">{t("practice")}</p>}
				</FormStack>
			</form>
		</Dialog>
	);
}
