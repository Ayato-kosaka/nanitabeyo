import type { CreateGuestInput, GuestContact, GuestDetail, UpdateGuestInput } from "@shared/contracts/guests";
import { isEmailLike } from "@shared/domain/guestBooking";
import { useState, type FormEvent } from "react";
import { useT } from "../../lib/i18n";
import { formatPhone, toE164 } from "../../lib/phone";
import { useStore } from "../../lib/store";
import { Button, Checkbox, Field, FormStack, Input, Notice, Sheet, showToast, Textarea } from "../../ui";
import { COMMON_ALLERGENS } from "../ledger";
import { WordPicker } from "../ledger/booking/WordPicker";
import { UNKNOWN_YEAR } from "./format";
import { formMessages } from "./messages";
import { useSend } from "./request";

type Draft = {
	name: string;
	nameKana: string;
	company: string;
	phone: string;
	email: string;
	birthday: string;
	allergies: readonly string[];
	preferences: string;
	note: string;
	tags: readonly string[];
	isVip: boolean;
};
const DIGITS = /^[\d+\s()-]{4,}$/;
const draftOf = (guest: GuestDetail | null, initialText: string): Draft => ({
	name: guest?.name ?? (DIGITS.test(initialText) ? "" : initialText),
	nameKana: guest?.nameKana ?? "",
	company: guest?.company ?? "",
	phone: guest === null && DIGITS.test(initialText) ? initialText : "",
	email: "",
	birthday: guest?.birthday ?? "",
	allergies: guest?.allergies ?? [],
	preferences: guest?.preferences ?? "",
	note: guest?.note ?? "",
	tags: guest?.tags ?? [],
	isVip: guest?.isVip ?? false,
});
const orNull = (text: string) => text.trim() || null;

/** お客様を足す・直す。電話とメールは «出す» を押すまで伏せたまま（見た記録を、直す人の分だけ残すため） */
export function GuestSheet({
	guest,
	initialText = "",
	tags = [],
	onClose,
	onSaved,
}: {
	guest: GuestDetail | null;
	/** 一覧で探していた言葉。いなかったので足す、のときに写す */
	initialText?: string;
	/** 店で使っているタグ */
	tags?: readonly string[];
	onClose: () => void;
	onSaved: (guest: GuestDetail) => void;
}) {
	const t = useT(formMessages);
	const { can } = useStore();
	const { send, isBusy } = useSend("guests");
	const [id] = useState(() => crypto.randomUUID());
	const [before] = useState(() => draftOf(guest, initialText));
	const [draft, setDraft] = useState(before);
	const [contact, setContact] = useState<GuestContact | null>(null);
	const [isTried, setIsTried] = useState(false);
	const [isConflict, setIsConflict] = useState(false);
	const change = (next: Partial<Draft>) => setDraft({ ...draft, ...next });
	const canSeeSensitive = can("guest:read_sensitive");
	const isContactShown = guest === null || contact !== null;
	const phoneE164 = draft.phone.trim() === "" ? null : toE164(draft.phone);
	const errors = {
		name: draft.name.trim() === "" ? t("nameNeeded") : null,
		phone: draft.phone.trim() !== "" && phoneE164 === null ? t("phoneBad") : null,
		email: draft.email.trim() !== "" && !isEmailLike(draft.email) ? t("emailBad") : null,
	};
	const shown = isTried ? errors : { name: null, phone: null, email: null };

	const reveal = async () => {
		const sent = await send<GuestContact>("POST", `/guests/${guest!.id}/contact`, undefined, { isReadOnly: true });
		if (!sent.ok) return;
		setContact(sent.data);
		change({ phone: sent.data.phoneE164 ? formatPhone(sent.data.phoneE164) : "", email: sent.data.email ?? "" });
	};
	const submit = async (event: FormEvent) => {
		event.preventDefault();
		setIsTried(true);
		if (Object.values(errors).some(Boolean)) {
			requestAnimationFrame(() => document.querySelector<HTMLElement>("[role=dialog] [aria-invalid='true']")?.focus());
			return;
		}
		const values = {
			name: draft.name.trim(),
			nameKana: orNull(draft.nameKana),
			company: orNull(draft.company),
			birthday: orNull(draft.birthday),
			allergies: [...draft.allergies],
			preferences: orNull(draft.preferences),
			note: orNull(draft.note),
			tags: [...draft.tags],
			isVip: draft.isVip,
			phoneE164,
			email: orNull(draft.email),
		};
		if (guest === null) {
			const sent = await send<GuestDetail>("POST", "/guests", { id, ...values } satisfies CreateGuestInput);
			if (sent.ok) {
				showToast({ message: t("added", { name: sent.data.name }) });
				onSaved(sent.data);
			}
			return;
		}
		// 触った項目だけを送る。伏せて見せていない項目を空で上書きしない
		const own = { phone: contact?.phoneE164 ?? null, email: contact?.email ?? null };
		const input: UpdateGuestInput = {
			lockNo: guest.lockNo,
			...(draft.name !== before.name && { name: values.name }),
			...(draft.nameKana !== before.nameKana && { nameKana: values.nameKana }),
			...(draft.company !== before.company && { company: values.company }),
			...(draft.birthday !== before.birthday && { birthday: values.birthday }),
			...(draft.allergies !== before.allergies && { allergies: values.allergies }),
			...(draft.preferences !== before.preferences && { preferences: values.preferences }),
			...(draft.note !== before.note && { note: values.note }),
			...(draft.tags !== before.tags && { tags: values.tags }),
			...(draft.isVip !== before.isVip && { isVip: values.isVip }),
			...(contact && phoneE164 !== own.phone && { phoneE164 }),
			...(contact && values.email !== own.email && { email: values.email }),
		};
		if (Object.keys(input).length === 1) return onClose();
		const sent = await send<GuestDetail>("PATCH", `/guests/${guest.id}`, input, { quietCodes: ["EDITED_BY_OTHERS"] });
		if (sent.ok) {
			showToast({ message: t("saved") });
			onSaved(sent.data);
		} else if (sent.code === "EDITED_BY_OTHERS") setIsConflict(true);
	};
	const formId = `guest-${id}`;
	return (
		<Sheet
			isOpen
			onClose={onClose}
			title={t(guest ? "editTitle" : "addTitle")}
			footer={
				<Button variant="primary" type="submit" form={formId} isBusy={isBusy} isFullWidth>
					{t("save")}
				</Button>
			}>
			<form id={formId} noValidate onSubmit={(event) => void submit(event)}>
				<FormStack>
					{isConflict && (
						<Notice tone="warn" title={t("conflictTitle")}>
							<p>{t("conflict")}</p>
						</Notice>
					)}
					<Field label={t("name")} hint={t("nameHint")} error={shown.name} isRequired>
						<Input
							value={draft.name}
							autoComplete="off"
							maxLength={100}
							onChange={(event) => change({ name: event.target.value })}
						/>
					</Field>
					<Field label={t("kana")}>
						<Input
							value={draft.nameKana}
							autoComplete="off"
							maxLength={100}
							onChange={(event) => change({ nameKana: event.target.value })}
						/>
					</Field>
					{isContactShown ? (
						<>
							<Field label={t("phone")} error={shown.phone}>
								<Input
									type="tel"
									inputMode="tel"
									autoComplete="off"
									value={draft.phone}
									onChange={(event) => change({ phone: event.target.value })}
								/>
							</Field>
							<Field label={t("email")} error={shown.email}>
								<Input
									type="email"
									inputMode="email"
									autoComplete="off"
									value={draft.email}
									onChange={(event) => change({ email: event.target.value })}
								/>
							</Field>
						</>
					) : (
						can("guest:read_contact") && (
							<Button className="self-start" isBusy={isBusy} onClick={() => void reveal()}>
								{t("editContact")}
							</Button>
						)
					)}
					{canSeeSensitive && (
						<>
							<Field label={t("allergy")}>
								<WordPicker
									label={t("allergy")}
									common={COMMON_ALLERGENS}
									value={draft.allergies}
									onChange={(allergies) => change({ allergies })}
									otherLabel={t("otherAllergy")}
								/>
							</Field>
							<Field label={t("preferences")} hint={t("preferencesHint")}>
								<Textarea
									value={draft.preferences}
									maxLength={1000}
									onChange={(event) => change({ preferences: event.target.value })}
								/>
							</Field>
							<Field label={t("note")} hint={t("noteHint")}>
								<Textarea
									value={draft.note}
									maxLength={4000}
									onChange={(event) => change({ note: event.target.value })}
								/>
							</Field>
						</>
					)}
					<Field label={t("tags")}>
						<WordPicker
							label={t("tags")}
							common={tags}
							value={draft.tags}
							onChange={(next) => change({ tags: next })}
							otherLabel={t("otherTag")}
						/>
					</Field>
					<Checkbox
						label={t("vip")}
						description={t("vipHint")}
						checked={draft.isVip}
						onChange={(isVip) => change({ isVip })}
					/>
					<Field label={t("company")}>
						<Input
							value={draft.company}
							autoComplete="off"
							maxLength={100}
							onChange={(event) => change({ company: event.target.value })}
						/>
					</Field>
					{!draft.birthday.startsWith(UNKNOWN_YEAR) && (
						<Field label={t("birthday")}>
							<Input
								type="date"
								value={draft.birthday}
								max={new Date().toISOString().slice(0, 10)}
								onChange={(event) => change({ birthday: event.target.value })}
							/>
						</Field>
					)}
				</FormStack>
			</form>
		</Sheet>
	);
}
