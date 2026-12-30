import { X } from "lucide-react";
import { useState, type FormEvent } from "react";
import type { AlertContactResult } from "@shared/contracts/stores";
import { isEmailLike } from "@shared/domain/guestBooking";
import { useT } from "../../../lib/i18n";
import { useMe } from "../../../lib/store";
import { Badge, Button, Field, IconButton, Input, List, Notice, showToast } from "../../../ui";
import { useStoreSend } from "../api";
import { FormError } from "../SettingsPage";
import { CodeForm } from "../verify/CodeForm";
import { wizardMessages } from "./messages";
import type { StepProps } from "./steps";

/** 予約の知らせが届くメール。ログインのメールはすぐ使え、別のアドレスは番号で確かめる */
export function ContactsStep({ storeId, setup, onDone }: StepProps) {
	const t = useT(wizardMessages);
	const me = useMe();
	const { send, isBusy } = useStoreSend(storeId);
	const [email, setEmail] = useState("");
	const [error, setError] = useState<string | null>(null);
	const [emailError, setEmailError] = useState<string | null>(null);
	const [codeError, setCodeError] = useState<string | null>(null);
	/** つながっていない «お試し» のとき、出した番号。画面を閉じたら «もう一度出す» で出し直す */
	const [mockCodes, setMockCodes] = useState<Readonly<Record<string, string>>>({});
	const myEmail = me.data?.user.email ?? null;
	const contacts = setup.contacts;
	const hasVerified = contacts.some((contact) => contact.isVerified);

	const add = async (address: string) => {
		setError(null);
		setEmailError(null);
		if (!isEmailLike(address)) return setEmailError(t("badEmail"));
		const result = await send<AlertContactResult>("POST", "/setup/contacts", { email: address });
		if (!result.ok) return setError(result.error);
		setEmail("");
		const { contact, mockCode } = result.data;
		if (mockCode) setMockCodes((current) => ({ ...current, [contact.id]: mockCode }));
	};
	const confirm = async (id: string, code: string) => {
		setCodeError(null);
		const result = await send("POST", `/setup/contacts/${id}/code`, { code });
		if (result.ok) showToast({ message: t("contactOk") });
		else setCodeError(result.error);
	};
	const remove = async (id: string) => {
		setError(null);
		const result = await send("DELETE", `/setup/contacts/${id}`);
		if (!result.ok) setError(result.error);
	};
	return (
		<div className="flex flex-col gap-5">
			<FormError text={error} />
			<p className="text-body text-ink-3">{t("contactsLead")}</p>
			{contacts.length > 0 && (
				<List label={t("contactEmail")}>
					{contacts.map((contact) => (
						<li key={contact.id} className="flex flex-col gap-3 py-2.5 pl-3">
							<div className="flex items-center gap-3">
								<div className="flex min-w-0 flex-1 flex-wrap items-center gap-x-2.5 gap-y-1">
									<span className="min-w-0 text-body font-semibold break-all">{contact.email}</span>
									{contact.isMine && <span className="text-note text-ink-3">{t("contactMine")}</span>}
									<Badge tone={contact.isVerified ? "ok" : "warn"}>
										{contact.isVerified ? t("contactVerified") : t("contactWaiting")}
									</Badge>
								</div>
								<IconButton
									label={t("contactRemove", { email: contact.email })}
									onClick={() => void remove(contact.id)}>
									<X aria-hidden className="size-5" />
								</IconButton>
							</div>
							{!contact.isVerified && (
								<div className="flex flex-col gap-3 pb-1">
									{mockCodes[contact.id] && (
										<Notice tone="warn">{t("contactMock", { code: mockCodes[contact.id]! })}</Notice>
									)}
									<CodeForm
										title={t("contactCode", { email: contact.email })}
										error={codeError}
										isBusy={isBusy}
										onSubmit={(code) => void confirm(contact.id, code)}
									/>
									<Button variant="quiet" className="-ml-4 self-start" onClick={() => void add(contact.email)}>
										{t("contactResend")}
									</Button>
								</div>
							)}
						</li>
					))}
				</List>
			)}
			{myEmail && !contacts.some((contact) => contact.isMine) && (
				<Button
					variant={contacts.length === 0 ? "primary" : "secondary"}
					className="max-w-full self-start py-2 !whitespace-normal break-all"
					isBusy={isBusy}
					onClick={() => void add(myEmail)}>
					{t("contactUseMine", { email: myEmail })}
				</Button>
			)}
			<form
				noValidate
				onSubmit={(event: FormEvent) => {
					event.preventDefault();
					void add(email.trim());
				}}
				className="flex items-start gap-2">
				<Field label={t("contactEmail")} error={emailError} className="flex-1">
					<Input
						type="email"
						value={email}
						maxLength={254}
						autoComplete="off"
						onChange={(event) => setEmail(event.target.value)}
					/>
				</Field>
				<Button type="submit" className="mt-7" isBusy={isBusy}>
					{t("contactAdd")}
				</Button>
			</form>
			{hasVerified && (
				<Button variant="primary" size="l" className="self-start" onClick={onDone}>
					{t("next")}
				</Button>
			)}
		</div>
	);
}
