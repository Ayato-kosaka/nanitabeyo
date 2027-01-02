import { useQuery } from "@tanstack/react-query";
import type { LedgerState } from "@shared/domain/ledger/types";
import { X } from "lucide-react";
import { useEffect, useState } from "react";
import { useLocale, useT } from "../../../lib/i18n";
import { toE164 } from "../../../lib/phone";
import { useStore } from "../../../lib/store";
import { formatDateShort } from "../../../lib/time";
import { useLedgerReads, type GuestMatch } from "../../../offline";
import { toServiceTime } from "@shared/domain/serviceDate";
import { Combobox, Field, IconButton, Input, useDebounced } from "../../../ui";
import type { BookingDraft } from "./draft";
import { bookingMessages } from "./messages";

const MIN_DIGITS = 4;
const MIN_LETTERS = 2;

/** 引ける長さになってから引く。1 文字ずつ問い合わせても、候補が多すぎて選べない */
const queryFrom = (text: string) => {
	const plain = text.normalize("NFKC").trim();
	const digits = plain.replace(/[\s()-]/g, "");
	if (/^\+?\d+$/.test(digits)) return digits.length >= MIN_DIGITS ? digits : null;
	return plain.length >= MIN_LETTERS ? plain : null;
};

function useGuestMatches(text: string, isEnabled: boolean) {
	const reads = useLedgerReads();
	const { store, can } = useStore();
	const query = queryFrom(useDebounced(text, 250));
	return useQuery({
		queryKey: ["ledger", store.id, "guests", query],
		queryFn: ({ signal }) => reads.findGuests(query!, signal),
		enabled: isEnabled && query !== null && can("guest:read"),
		// 引けなくても入力は止めない。候補が出ないだけ
		retry: false,
		throwOnError: false,
	});
}

/** 電話番号と名前。どちらを先に打っても、前に来た人が出る。メールアドレスは、通知を希望するお客様だけ */
export function GuestFields({
	state,
	draft,
	guest,
	onChange,
	onPick,
	errors,
	isPassive = false,
}: {
	state: LedgerState;
	draft: BookingDraft;
	/** 名簿から選んだ人 */
	guest: GuestMatch | null;
	onChange: (patch: Partial<BookingDraft>) => void;
	onPick: (guest: GuestMatch | null) => void;
	errors: { name?: string; phone?: string; email?: string };
	/** もう入っている予約を直すとき。名簿の人へ勝手につなぎ替えない */
	isPassive?: boolean;
}) {
	const t = useT(bookingMessages);
	const [touched, setTouched] = useState({ phone: !isPassive, name: !isPassive });
	const byPhone = useGuestMatches(draft.phone, guest === null && touched.phone);
	const byName = useGuestMatches(draft.name, guest === null && touched.name);
	const describe = useGuestFacts(state);
	const items = (matches: readonly GuestMatch[] | undefined) =>
		(matches ?? []).map((match) => ({
			value: match.id,
			label: match.name || t("guestCard"),
			description: describe(match),
		}));
	const pick = (matches: readonly GuestMatch[] | undefined, id: string) =>
		onPick(matches?.find((match) => match.id === id) ?? null);

	// 番号を全部打って 1 人に決まったら、選ぶ手間を省いて出す。名前を先に聞いて打っていたら触らない
	const only = toE164(draft.phone) && byPhone.data?.length === 1 ? byPhone.data[0]! : null;
	const isBlank = draft.name.trim() === "";
	// «別の方» で解除したお客様を、同じ電話番号からもう一度選択しない
	const [declinedId, setDeclinedId] = useState<string | null>(null);
	useEffect(() => {
		if (only && only.id !== declinedId && isBlank && guest === null && !isPassive) onPick(only);
	}, [only, declinedId, isBlank, guest, onPick, isPassive]);

	return (
		<div className="flex flex-col gap-4">
			<Field
				label={t("phone")}
				hint={isPassive ? undefined : t("phoneHint")}
				error={errors.phone}
				showOptional={!isPassive}>
				<Combobox
					inputMode="tel"
					text={draft.phone}
					onTextChange={(phone) => {
						setTouched((current) => ({ ...current, phone: true }));
						onChange({ phone });
					}}
					items={items(byPhone.data)}
					// 候補が無いときに «見つかりません» を出すと、新しい客の番号が間違いに見える
					isLoading={!byPhone.data?.length}
					onSelect={(item) => pick(byPhone.data, item.value)}
				/>
			</Field>
			<Field label={t("name")} hint={isPassive ? undefined : t("nameHint")} error={errors.name} isRequired={!isPassive}>
				<Combobox
					text={draft.name}
					onTextChange={(name) => {
						setTouched((current) => ({ ...current, name: true }));
						onChange({ name });
					}}
					items={items(byName.data)}
					isLoading={!byName.data?.length}
					onSelect={(item) => pick(byName.data, item.value)}
				/>
			</Field>
			{guest && (
				<div
					data-testid="guest-card"
					className="flex items-start gap-2 rounded-m border border-line-strong bg-surface-2 py-2 pr-1 pl-3">
					<div className="min-w-0 flex-1">
						<p className="font-bold [overflow-wrap:anywhere]">{guest.name || t("guestCard")}</p>
						<p className="text-note text-ink-2">{describe(guest)}</p>
						{guest.isBlocked && <p className="text-note font-bold text-danger">{t("blockedGuest")}</p>}
						{(guest.note || guest.preferences) && (
							<p className="text-note whitespace-pre-line [overflow-wrap:anywhere]">
								{[guest.preferences, guest.note].filter(Boolean).join("\n")}
							</p>
						)}
					</div>
					<IconButton
						label={t("otherGuest")}
						onClick={() => {
							setDeclinedId(guest.id);
							onPick(null);
						}}>
						<X aria-hidden className="size-5" />
					</IconButton>
				</div>
			)}
			<Field
				label={t("email")}
				hint={isPassive ? undefined : t("emailHint")}
				error={errors.email}
				showOptional={!isPassive}>
				<Input
					type="email"
					inputMode="email"
					autoComplete="off"
					autoCapitalize="none"
					maxLength={254}
					value={draft.email}
					onChange={(event) => onChange({ email: event.target.value })}
				/>
			</Field>
		</div>
	);
}

/** «6回目のご来店・前回 11/3（火）・無断キャンセル 1回» */
export function useGuestFacts(state: LedgerState) {
	const t = useT(bookingMessages);
	const locale = useLocale();
	return (guest: Pick<GuestMatch, "visitCount" | "lastVisitMs" | "noShowCount"> & { phoneLast4?: string | null }) =>
		[
			guest.visitCount > 0 ? t("visits", { n: guest.visitCount + 1 }) : t("firstVisit"),
			guest.lastVisitMs !== null &&
				t("lastVisit", {
					date: formatDateShort(
						toServiceTime(new Date(guest.lastVisitMs), state.timeZone, state.settings.dayEndHour).serviceDate,
						locale,
					),
				}),
			guest.phoneLast4 && t("phoneEnd", { n: guest.phoneLast4 }),
			guest.noShowCount > 0 && t("noShows", { n: guest.noShowCount }),
		]
			.filter(Boolean)
			.join("・");
}
