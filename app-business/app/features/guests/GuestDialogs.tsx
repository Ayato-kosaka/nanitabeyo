import type { EraseGuestResult, GuestCard, GuestDetail } from "@shared/contracts/guests";
import { useState } from "react";
import { useT } from "../../lib/i18n";
import { Button, ConfirmDialog, Dialog, Field, FormStack, Input, showToast, Textarea } from "../../ui";
import { guestMessages } from "./messages";
import { useSend } from "./request";

type Props = { guest: GuestDetail; onClose: () => void };

/** 次に予約を入れようとしたとき、店の人に «受付停止» と出すフラグ。理由が無いと、後の人が外してよいか決められない */
export function BlockDialog({ guest, onClose }: Props) {
	const t = useT(guestMessages);
	const { send, isBusy } = useSend("guests");
	const [reason, setReason] = useState("");
	const [isTried, setIsTried] = useState(false);
	const submit = async () => {
		setIsTried(true);
		if (reason.trim() === "") return;
		const sent = await send("PUT", `/guests/${guest.id}/block`, { isBlocked: true, reason: reason.trim() });
		if (sent.ok) {
			showToast({ message: t("blockedDone") });
			onClose();
		}
	};
	return (
		<Dialog
			isOpen
			onClose={onClose}
			title={t("blockTitle", { name: guest.name })}
			footer={
				<Button variant="danger" isBusy={isBusy} onClick={() => void submit()}>
					{t("blockSubmit")}
				</Button>
			}>
			<p className="text-body text-ink-2">{t("blockBody")}</p>
			<Field
				label={t("blockReason")}
				hint={t("blockReasonHint")}
				error={isTried && reason.trim() === "" ? t("blockReasonNeeded") : null}
				isRequired>
				<Textarea value={reason} maxLength={500} onChange={(event) => setReason(event.target.value)} />
			</Field>
		</Dialog>
	);
}

export function MergeGuestDialog({ guest, other, onClose }: Props & { other: GuestCard }) {
	const t = useT(guestMessages);
	const { send, isBusy } = useSend("guests");
	const submit = async () => {
		const sent = await send<GuestDetail>("POST", `/guests/${guest.id}/merge`, { otherGuestId: other.id });
		if (sent.ok) showToast({ message: t("merged") });
		onClose();
	};
	return (
		<ConfirmDialog
			isOpen
			onClose={onClose}
			onConfirm={() => void submit()}
			isBusy={isBusy}
			isDanger={false}
			title={t("mergeTitle", { name: guest.name, other: other.name })}
			body={t("mergeBody", { name: guest.name })}
			confirmLabel={t("merge")}
		/>
	);
}

/** 戻せないので、名前を打ってもらう */
export function EraseDialog({ guest, onClose }: Props) {
	const t = useT(guestMessages);
	const { send, isBusy } = useSend("guests");
	const [name, setName] = useState("");
	const [isTried, setIsTried] = useState(false);
	const isSame = name.trim() === guest.name;
	const submit = async () => {
		setIsTried(true);
		if (!isSame) return;
		const sent = await send<EraseGuestResult>("POST", `/guests/${guest.id}/erase`, { confirmName: name.trim() });
		if (sent.ok) {
			showToast({ message: t("erased") });
			onClose();
		}
	};
	return (
		<Dialog
			isOpen
			onClose={onClose}
			title={t("eraseTitle", { name: guest.name })}
			footer={
				<Button variant="danger" isBusy={isBusy} onClick={() => void submit()}>
					{t("eraseSubmit")}
				</Button>
			}>
			<FormStack>
				<p className="text-body text-ink-2">{t("eraseBody")}</p>
				<Field label={t("eraseConfirm", { name: guest.name })} error={isTried && !isSame ? t("eraseMismatch") : null}>
					<Input value={name} autoComplete="off" onChange={(event) => setName(event.target.value)} />
				</Field>
			</FormStack>
		</Dialog>
	);
}
