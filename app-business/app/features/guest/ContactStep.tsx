import type { GuestBookingPage, GuestHold, GuestQuestion } from "@shared/contracts/guestBooking";
import { ALLERGEN_KEYS, OCCASION_KEYS } from "@shared/domain/guestBooking";
import { useRef, useState, type ReactNode } from "react";
import { env } from "../../lib/env";
import { useLocale, useT } from "../../lib/i18n";
import { Button, Checkbox, ChipGroup, ChipMultiGroup, Field, Input, Textarea } from "../../ui";
import { Block } from "./Block";
import { BottomBar } from "./BottomBar";
import { checkContact, hasErrors, type Answer, type Contact, type ContactErrors } from "./contact";
import { ContactFields } from "./ContactFields";
import { wishMessages } from "./contactMessages";
import { useGuestFormat, useGuestT } from "./format";

export { emptyContact, toContactBody, type Contact } from "./contact";

const SUBMIT = { card_guarantee: "submitCard", deposit: "submitPay", prepay: "submitPay" } as const;

/** 連絡先・要望・取消の決まり。最後の 1 押しまで同じ画面で終える */
export function ContactStep({
	page,
	hold,
	contact,
	onContact,
	onSubmit,
	coupons,
	problem,
	isBusy,
	isBlocked,
}: {
	page: GuestBookingPage;
	hold: GuestHold;
	contact: Contact;
	onContact: (contact: Contact) => void;
	onSubmit: () => void;
	/** クーポンの選択。使えるものが無い店舗・来店日では null */
	coupons: ReactNode;
	problem: ReactNode;
	isBusy: boolean;
	isBlocked: boolean;
}) {
	const t = useGuestT();
	const wish = useT(wishMessages);
	const { terms } = hold;
	const needsAgreement = terms !== null && terms.kind !== "none";
	const [isChecked, setIsChecked] = useState(false);
	const form = useRef<HTMLFormElement>(null);
	const change = (patch: Partial<Contact>) => onContact({ ...contact, ...patch });
	// 1 度押すまでは直す所を出さない。押したあとは、打つたびに消えていく
	const errors: ContactErrors = isChecked ? checkContact(contact, page.questions, needsAgreement) : {};
	const submit = () => {
		setIsChecked(true);
		if (hasErrors(checkContact(contact, page.questions, needsAgreement))) {
			requestAnimationFrame(() => {
				const first = form.current?.querySelector<HTMLElement>("[aria-invalid=true], [data-invalid=true]");
				first?.focus();
				first?.scrollIntoView({ block: "center" });
			});
			return;
		}
		onSubmit();
	};
	const submitKey =
		terms && terms.kind !== "none"
			? SUBMIT[terms.kind]
			: hold.confirmMode === "request"
				? "submitRequest"
				: "submitBook";
	return (
		<form
			ref={form}
			noValidate
			className="flex flex-col gap-8"
			onSubmit={(event) => {
				event.preventDefault();
				if (!isBusy && !isBlocked) submit();
			}}>
			<div className="flex flex-col gap-5">
				<ContactFields contact={contact} errors={errors} onChange={change} />
			</div>

			{page.questions.length > 0 && (
				<Block title={t("questions")}>
					<div className="flex flex-col gap-5">
						{page.questions.map((question) => (
							<Question
								key={question.id}
								question={question}
								answer={contact.answers[question.id]}
								error={errors.answers?.[question.id] ? t(errors.answers[question.id]!) : null}
								onAnswer={(answer) => change({ answers: { ...contact.answers, [question.id]: answer } })}
							/>
						))}
					</div>
				</Block>
			)}

			<div className="flex flex-col gap-5">
				<Field label={t("allergies")} showOptional hint={t("allergyNote")}>
					<div className="flex flex-col gap-3">
						<ChipMultiGroup
							label={t("allergies")}
							options={ALLERGEN_KEYS.map((key) => ({ value: key, label: wish(key) }))}
							value={contact.allergens}
							onChange={(allergens) => change({ allergens })}
						/>
						<Input
							aria-label={t("allergyOther")}
							placeholder={t("allergyOther")}
							maxLength={200}
							value={contact.allergyOther}
							onChange={(event) => change({ allergyOther: event.target.value })}
						/>
					</div>
				</Field>
				<Block title={t("occasion")} aside={t("optional")}>
					<ChipMultiGroup
						label={t("occasion")}
						options={OCCASION_KEYS.map((key) => ({ value: key, label: wish(key) }))}
						value={contact.occasion ? [contact.occasion] : []}
						// もう一度押すと外せる。選んだら前のものと入れ替わる
						onChange={(next) => change({ occasion: next.find((key) => key !== contact.occasion) ?? null })}
					/>
				</Block>
				<Field label={t("request")} showOptional hint={page.notePrompt ?? t("requestHint")}>
					<Textarea
						rows={3}
						maxLength={2000}
						value={contact.request}
						onChange={(event) => change({ request: event.target.value })}
					/>
				</Field>
			</div>

			{coupons}
			<Checkbox
				label={t("marketing", { store: page.storeName })}
				description={t("marketingHint")}
				checked={contact.marketingOptIn}
				onChange={(marketingOptIn) => change({ marketingOptIn })}
			/>
			<Policy page={page} hold={hold}>
				{needsAgreement && (
					<div tabIndex={-1} data-invalid={Boolean(errors.agree)} className="outline-none">
						<Checkbox
							label={t("policyAgree")}
							checked={contact.hasAgreed}
							onChange={(hasAgreed) => change({ hasAgreed })}
						/>
						{errors.agree && (
							<p role="alert" className="text-note font-semibold text-danger">
								{t(errors.agree)}
							</p>
						)}
					</div>
				)}
			</Policy>

			<BottomBar notice={problem}>
				<Button
					type="submit"
					variant="primary"
					size="l"
					isFullWidth
					isBusy={isBusy}
					disabledReason={isBlocked ? t("holdOverTitle") : null}>
					{t(submitKey)}
				</Button>
				<LegalLine />
			</BottomBar>
		</form>
	);
}

/** いつまで自分で変えられるかを、«何日前» ではなく日付で書く */
function Policy({ page, hold, children }: { page: GuestBookingPage; hold: GuestHold; children: ReactNode }) {
	const t = useGuestT();
	const { moment } = useGuestFormat();
	const deadlineMs = hold.startMs - page.changeDeadlineMinutes * 60_000;
	return (
		<Block title={t("policyTitle")}>
			<div className="flex flex-col gap-2 text-note text-ink-2">
				<p>
					{deadlineMs > Date.now() ? t("policySelf", { deadline: moment(deadlineMs, page.timeZone) }) : t("policyNone")}
				</p>
				{hold.terms?.lines.map((line) => (
					<p key={line}>{line}</p>
				))}
				{page.cancelPolicyText && <p className="whitespace-pre-line">{page.cancelPolicyText}</p>}
			</div>
			{children}
		</Block>
	);
}

function LegalLine() {
	const t = useGuestT();
	const locale = useLocale();
	const base = `${env.consumerUrl}/${locale === "ja" ? "ja-JP" : "en-US"}/legal`;
	const link = (key: "terms" | "privacy") => (
		<a key={key} href={`${base}/${key}`} target="_blank" rel="noreferrer" className="underline underline-offset-2">
			{t(key)}
		</a>
	);
	return (
		<p className="pt-2 text-center text-sub text-ink-3">
			{t("legal")
				.split(/(\{terms\}|\{privacy\})/)
				.map((part) => (part === "{terms}" ? link("terms") : part === "{privacy}" ? link("privacy") : part))}
		</p>
	);
}

function Question({
	question,
	answer,
	error,
	onAnswer,
}: {
	question: GuestQuestion;
	answer: Answer | undefined;
	error: string | null;
	onAnswer: (answer: Answer) => void;
}) {
	const t = useGuestT();
	const { kind, label, options, isRequired } = question;
	const control = {
		text: () => (
			<Textarea
				maxLength={1000}
				value={typeof answer === "string" ? answer : ""}
				onChange={(event) => onAnswer(event.target.value)}
			/>
		),
		yes_no: () => (
			<ChipGroup
				label={label}
				options={[
					{ value: "yes", label: t("yes") },
					{ value: "no", label: t("no") },
				]}
				value={answer === undefined ? null : answer === true ? "yes" : "no"}
				onChange={(next) => onAnswer(next === "yes")}
			/>
		),
		select: () => (
			<ChipGroup
				label={label}
				options={options}
				value={typeof answer === "string" ? answer : null}
				onChange={onAnswer}
			/>
		),
		multi_select: () => (
			<ChipMultiGroup label={label} options={options} value={Array.isArray(answer) ? answer : []} onChange={onAnswer} />
		),
	}[kind]();
	return (
		<div tabIndex={-1} data-invalid={Boolean(error)} className="outline-none">
			<Field label={label} isRequired={isRequired} error={error}>
				{control}
			</Field>
		</div>
	);
}
