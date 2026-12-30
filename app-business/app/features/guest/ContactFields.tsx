import { DIAL_CODES, type DialRegion } from "@shared/domain/guestBooking";
import { useMemo } from "react";
import { Field, Input, Select } from "../../ui";
import type { Contact, ContactErrors } from "./contact";
import { useGuestT } from "./format";
import { useLocale } from "../../lib/i18n";

/**
 * 名前・メール・電話。必須の項目を先に並べる。ブラウザの自動入力が効くように、autocomplete を正しく付ける。
 * #2267 お知らせはメールだけで送信するため、メールアドレスを必須とする
 */
export function ContactFields({
	contact,
	errors,
	onChange,
	isWaiting = false,
}: {
	contact: Contact;
	errors: ContactErrors;
	/** キャンセル待ちの登録か。メールで届く内容の説明を変える */
	isWaiting?: boolean;
	onChange: (patch: Partial<Contact>) => void;
}) {
	const t = useGuestT();
	const locale = useLocale();
	const regions = useMemo(() => {
		const names = new Intl.DisplayNames(locale, { type: "region" });
		return DIAL_CODES.map(({ region, code }) => ({ value: region, label: `+${code} ${names.of(region) ?? region}` }));
	}, [locale]);
	const errorText = (key: "name" | "phone" | "email") => {
		const message = errors[key];
		return message ? t(message) : null;
	};
	return (
		<>
			<Field label={t("name")} isRequired error={errorText("name")}>
				<Input
					name="name"
					autoComplete="name"
					maxLength={100}
					value={contact.name}
					onChange={(event) => onChange({ name: event.target.value })}
				/>
			</Field>
			<Field
				label={t("email")}
				isRequired
				error={errorText("email")}
				hint={t(isWaiting ? "emailHintWait" : "emailHint")}>
				<Input
					name="email"
					type="email"
					autoComplete="email"
					inputMode="email"
					autoCapitalize="none"
					spellCheck={false}
					maxLength={254}
					value={contact.email}
					onChange={(event) => onChange({ email: event.target.value })}
				/>
			</Field>
			<Field label={t("phone")} showOptional error={errorText("phone")} hint={t("phoneHint")}>
				{/* 国番号は、ほとんどの人が触らない。幅を取らず、欄の左に置く */}
				<div className="flex gap-2">
					<DialSelect
						label={t("dialCode")}
						options={regions}
						value={contact.region}
						onChange={(region) => onChange({ region })}
					/>
					<Input
						name="tel"
						type="tel"
						autoComplete="tel-national"
						inputMode="tel"
						maxLength={20}
						value={contact.phone}
						onChange={(event) => onChange({ phone: event.target.value })}
						className="min-w-0 flex-1"
					/>
				</div>
			</Field>
		</>
	);
}

/** Field の名前は電話の欄に付ける。国番号は自分の名前で読ませる */
function DialSelect({
	label,
	options,
	value,
	onChange,
}: {
	label: string;
	options: { value: DialRegion; label: string }[];
	value: DialRegion;
	onChange: (region: DialRegion) => void;
}) {
	return (
		<Select
			id="guest-dial-code"
			aria-label={label}
			options={options}
			value={value}
			onChange={onChange}
			className="w-[132px] shrink-0"
		/>
	);
}
