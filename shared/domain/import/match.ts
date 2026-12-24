/**
 * #2194 同じ客かどうかの判定。取り込みだけでなく、予約の受付で «この電話の客» を探すときも同じ規則を使える。
 *
 * | 重なり | どうするか |
 * | --- | --- |
 * | 電話（かメール）が同じで、名前も合う | 同じ人として足し込む |
 * | 電話（かメール）が同じで、名前が違う | 店が選ぶ（家族・会社の電話） |
 * | 名前と誕生日が同じで、電話が違う・無い | 店が選ぶ（番号を変えた人） |
 * | 名前だけ同じ | 別の人のまま |
 */
import type { GuestRecord } from "./guests";
import { areSamePerson } from "./person";
import { nameKey } from "./text";

export type GuestIdentity = Pick<GuestRecord, "name" | "nameKana" | "phoneE164" | "email" | "birthday">;
export type ExistingGuest = GuestRecord & { id: string };

export type AskReason = "phone_other_name" | "email_other_name" | "name_and_birthday";
export type MatchResult<Id> =
	| { type: "none"; hasSameName: boolean }
	| { type: "same"; id: Id; by: "phone" | "email" }
	| { type: "ask"; reason: AskReason; candidates: readonly Id[] };

/** 名前の違う人がこれより多く同じ番号を使っていたら、会社やホテルの番号とみなし、いちいち聞かない */
export const SHARED_PHONE_LIMIT = 3;

export type GuestIndex<Id> = {
	add: (id: Id, guest: GuestIdentity) => void;
	/** 足し込んで増えた電話・メールでも引けるようにする */
	find: (guest: GuestIdentity) => MatchResult<Id>;
	isSharedPhone: (phoneE164: string | null) => boolean;
};

export function createGuestIndex<Id>(): GuestIndex<Id> {
	type Entry = { id: Id; guest: GuestIdentity };
	const byPhone = new Map<string, Entry[]>();
	const byEmail = new Map<string, Entry[]>();
	const byName = new Map<string, Entry[]>();
	const put = (map: Map<string, Entry[]>, key: string | null, entry: Entry) => {
		if (!key) return;
		const list = map.get(key);
		if (list) list.push(entry);
		else map.set(key, [entry]);
	};
	const pick = (entries: readonly Entry[], guest: GuestIdentity): Entry | null => {
		const same = entries.filter((entry) => areSamePerson(entry.guest, guest));
		const key = nameKey(guest.name);
		return same.find((entry) => nameKey(entry.guest.name) === key) ?? same[0] ?? null;
	};
	const isSharedPhone = (phoneE164: string | null) => {
		const entries = phoneE164 ? (byPhone.get(phoneE164) ?? []) : [];
		return new Set(entries.map(({ guest }) => nameKey(guest.name))).size >= SHARED_PHONE_LIMIT;
	};
	return {
		add(id, guest) {
			const entry = { id, guest };
			put(byPhone, guest.phoneE164, entry);
			put(byEmail, guest.email, entry);
			put(byName, nameKey(guest.name), entry);
		},
		isSharedPhone,
		find(guest) {
			const phones = guest.phoneE164 ? (byPhone.get(guest.phoneE164) ?? []) : [];
			const byPhoneMatch = pick(phones, guest);
			if (byPhoneMatch) return { type: "same", id: byPhoneMatch.id, by: "phone" };
			const emails = guest.email ? (byEmail.get(guest.email) ?? []) : [];
			const byEmailMatch = pick(emails, guest);
			if (byEmailMatch) return { type: "same", id: byEmailMatch.id, by: "email" };
			const names = byName.get(nameKey(guest.name)) ?? [];
			if (phones.length > 0 && !isSharedPhone(guest.phoneE164))
				return { type: "ask", reason: "phone_other_name", candidates: phones.map(({ id }) => id) };
			if (emails.length > 0 && emails.length < SHARED_PHONE_LIMIT)
				return { type: "ask", reason: "email_other_name", candidates: emails.map(({ id }) => id) };
			const born = names.filter((entry) => guest.birthday !== null && entry.guest.birthday === guest.birthday);
			if (born.length > 0) return { type: "ask", reason: "name_and_birthday", candidates: born.map(({ id }) => id) };
			return { type: "none", hasSameName: names.length > 0 };
		},
	};
}
