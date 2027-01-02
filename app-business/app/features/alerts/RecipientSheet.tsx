import { useState } from "react";
import type { AlertRecipient, AlertRecipientResult } from "@shared/contracts/alerts";
import { STORE_ALERT_EVENTS, type AlertEvent } from "@shared/domain/alerts";
import { isEmailLike } from "@shared/domain/guestBooking";
import { storePath } from "../../lib/api";
import { useT } from "../../lib/i18n";
import {
	Button,
	Checkbox,
	ConfirmDialog,
	Dialog,
	Field,
	FormStack,
	Input,
	Notice,
	RadioList,
	Sheet,
	showToast,
} from "../../ui";
import { useSend } from "../org/api";
import { alertEventMessages, alertMessages } from "./messages";

const pathOf = (storeId: string, rest = "") => storePath(storeId, `/alert-settings/recipients${rest}`);
export type CodeRequest = { recipient: AlertRecipient; mockCode: string | null };

/** 宛先の追加と、受け取る通知の変更 */
export function RecipientSheet({
	storeId,
	recipient,
	onClose,
	onAdded,
}: {
	storeId: string;
	/** null は追加 */
	recipient: AlertRecipient | null;
	onClose: () => void;
	onAdded: (added: CodeRequest) => void;
}) {
	const t = useT(alertMessages);
	const eventName = useT(alertEventMessages);
	const { send, isBusy } = useSend();
	const [email, setEmail] = useState("");
	const [mode, setMode] = useState<"all" | "some">(recipient && recipient.events.length > 0 ? "some" : "all");
	const [events, setEvents] = useState<readonly AlertEvent[]>(
		recipient && recipient.events.length > 0 ? recipient.events : STORE_ALERT_EVENTS,
	);
	const [hasTried, setHasTried] = useState(false);
	const [error, setError] = useState<string | null>(null);
	const [isRemoving, setIsRemoving] = useState(false);
	const isBadEmail = !recipient && !isEmailLike(email);
	const isEmpty = mode === "some" && events.length === 0;
	const save = async () => {
		setHasTried(true);
		setError(null);
		if (isBadEmail || isEmpty) return;
		const chosen = mode === "all" ? [] : events;
		if (recipient) {
			const result = await send("PUT", pathOf(storeId, `/${recipient.id}`), { events: chosen });
			if (!result.ok) return setError(result.error);
			showToast({ message: t("saved") });
			return onClose();
		}
		const result = await send<AlertRecipientResult>("POST", pathOf(storeId), { email: email.trim(), events: chosen });
		if (!result.ok) return setError(result.error);
		onClose();
		if (result.data.recipient.isVerified) showToast({ message: t("added") });
		else onAdded(result.data);
	};
	/** 確認の途中の宛先。前のコードは期限が切れている場合があるため、再送してから入力してもらう */
	const askCode = async () => {
		setError(null);
		const result = await send<AlertRecipientResult>("POST", pathOf(storeId), {
			email: recipient!.email,
			events: recipient!.events,
		});
		if (!result.ok) return setError(result.error);
		onClose();
		onAdded(result.data);
	};
	const remove = async () => {
		const result = await send("DELETE", pathOf(storeId, `/${recipient!.id}`));
		setIsRemoving(false);
		if (!result.ok) return setError(result.error);
		showToast({ message: t("removed") });
		onClose();
	};
	return (
		<Sheet
			isOpen
			onClose={onClose}
			title={recipient ? recipient.email : t("addRecipientTitle")}
			description={recipient?.memberName ? t("memberOf", { name: recipient.memberName }) : undefined}
			footer={
				<Button variant="primary" isBusy={isBusy && !isRemoving} onClick={() => void save()}>
					{t(recipient ? "save" : "add")}
				</Button>
			}>
			<FormStack>
				{error && (
					<div role="alert">
						<Notice tone="danger">{error}</Notice>
					</div>
				)}
				{recipient?.isStopped && (
					<Notice tone="warn" title={t("stopped")}>
						{t("stoppedBody")}
					</Notice>
				)}
				{recipient && !recipient.isVerified && !recipient.isStopped && (
					<Notice
						tone="warn"
						title={t("unverified")}
						action={
							<Button isBusy={isBusy && !isRemoving} onClick={() => void askCode()}>
								{t("codeEnter")}
							</Button>
						}>
						{t("unverifiedBody")}
					</Notice>
				)}
				{!recipient && (
					<Field label={t("email")} isRequired error={hasTried && isBadEmail ? t("badEmail") : null}>
						<Input
							type="email"
							value={email}
							maxLength={254}
							autoCapitalize="none"
							onChange={(event) => setEmail(event.target.value)}
						/>
					</Field>
				)}
				<div className="flex flex-col gap-1.5">
					<p className="text-body font-semibold">{t("receive")}</p>
					<RadioList
						label={t("receive")}
						value={mode}
						onChange={setMode}
						options={[
							{ value: "all", label: t("receiveAll") },
							{ value: "some", label: t("receiveSome") },
						]}
					/>
				</div>
				{mode === "some" && (
					<fieldset>
						<legend className="sr-only">{t("receive")}</legend>
						{STORE_ALERT_EVENTS.map((event) => (
							<Checkbox
								key={event}
								label={eventName(event)}
								checked={events.includes(event)}
								onChange={(isOn) =>
									// この画面に文言が無い種類は選択肢に出ないため、変更せずに残す
									setEvents([
										...events.filter((item) => !STORE_ALERT_EVENTS.includes(item)),
										...STORE_ALERT_EVENTS.filter((item) => (item === event ? isOn : events.includes(item))),
									])
								}
							/>
						))}
						{hasTried && isEmpty && <p className="text-note font-semibold text-danger">{t("needEvent")}</p>}
					</fieldset>
				)}
				{recipient && (
					<div>
						<Button variant="quiet" className="-mx-2 px-2 text-danger!" onClick={() => setIsRemoving(true)}>
							{t("remove")}
						</Button>
					</div>
				)}
			</FormStack>
			<ConfirmDialog
				isOpen={isRemoving}
				onClose={() => setIsRemoving(false)}
				onConfirm={() => void remove()}
				isBusy={isBusy}
				title={t("removeTitle", { email: recipient?.email ?? "" })}
				body={t("removeBody")}
				confirmLabel={t("remove")}
			/>
		</Sheet>
	);
}

export function CodeDialog({
	storeId,
	request,
	onClose,
}: {
	storeId: string;
	request: CodeRequest;
	onClose: () => void;
}) {
	const t = useT(alertMessages);
	const { send, isBusy } = useSend();
	const [code, setCode] = useState("");
	const [error, setError] = useState<string | null>(null);
	const digits = code.normalize("NFKC").replace(/\D/g, "");
	const confirm = async () => {
		setError(null);
		const result = await send("POST", pathOf(storeId, `/${request.recipient.id}/code`), { code: digits });
		if (!result.ok) return setError(result.error);
		showToast({ message: t("codeDone") });
		onClose();
	};
	return (
		<Dialog
			isOpen
			onClose={onClose}
			title={t("codeTitle")}
			footer={
				<Button
					variant="primary"
					isBusy={isBusy}
					disabledReason={digits.length === 6 ? null : t("needCode")}
					onClick={() => void confirm()}>
					{t("codeRun")}
				</Button>
			}>
			<p className="text-body break-words">{t("codeBody", { email: request.recipient.email })}</p>
			{request.mockCode && <Notice tone="warn">{t("codePractice", { code: request.mockCode })}</Notice>}
			<Field label={t("code")} error={error}>
				<Input
					value={code}
					inputMode="numeric"
					autoComplete="one-time-code"
					maxLength={12}
					className="tabular-nums"
					onChange={(event) => setCode(event.target.value)}
				/>
			</Field>
		</Dialog>
	);
}
