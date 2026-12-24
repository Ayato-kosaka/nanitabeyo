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
import { isSamePersonKeys, personKeys, type PersonKeys } from "./person";

export type GuestIdentity = Pick<GuestRecord, "name" | "nameKana" | "phoneE164" | "email" | "birthday">;
export type ExistingGuest = GuestRecord & { id: string };

export type AskReason = "phone_other_name" | "email_other_name" | "name_and_birthday";
export type MatchResult<Id> =
	| { type: "none"; hasSameName: boolean }
	| { type: "same"; id: Id; by: "phone" | "email" }
	| { type: "ask"; reason: AskReason; candidates: readonly Id[] };

/** 名前の違う人がこれより多く同じ番号を使っていたら、会社やホテルの番号とみなし、いちいち聞かない */
export const SHARED_PHONE_LIMIT = 3;

/** 1 つの番号で見比べる人数。代表番号に何万人もいるファイルで、全員と総当たりにしない */
const MAX_COMPARED = 50;

export type GuestIndex<Id> = {
	/** 同じ id でもう一度呼ぶと、名前などを新しい方で見るようになる（前の電話・メールでも引けるまま） */
	add: (id: Id, guest: GuestIdentity) => void;
	find: (guest: GuestIdentity) => MatchResult<Id>;
	isSharedPhone: (phoneE164: string | null) => boolean;
};

export function createGuestIndex<Id>(): GuestIndex<Id> {
	type Entry = { id: Id; keys: PersonKeys };
	type Bucket = { entries: Set<Entry>; byName: Map<string, Entry> };
	const byId = new Map<Id, Entry>();
	const byPhone = new Map<string, Bucket>();
	const byEmail = new Map<string, Bucket>();
	const byBirth = new Map<string, Set<Entry>>();
	const names = new Set<string>();

	const put = (map: Map<string, Bucket>, key: string | null, entry: Entry) => {
		if (!key) return;
		const bucket = map.get(key) ?? { entries: new Set<Entry>(), byName: new Map<string, Entry>() };
		map.set(key, bucket);
		bucket.entries.add(entry);
		if (!bucket.byName.has(entry.keys.nameKey)) bucket.byName.set(entry.keys.nameKey, entry);
	};
	const first = (bucket: Bucket | undefined) => {
		const found: Entry[] = [];
		for (const entry of bucket?.entries ?? []) if (found.push(entry) >= MAX_COMPARED) break;
		return found;
	};
	const pick = (bucket: Bucket | undefined, keys: PersonKeys): Entry | null => {
		const exact = bucket?.byName.get(keys.nameKey);
		// 名字だけだった記録に姓名を書き足したあとは、前の名前で引いてはいけない
		if (exact?.keys.nameKey === keys.nameKey) return exact;
		return first(bucket).find((entry) => isSamePersonKeys(entry.keys, keys)) ?? null;
	};
	const isShared = (bucket: Bucket | undefined) =>
		new Set(first(bucket).map(({ keys }) => keys.nameKey)).size >= SHARED_PHONE_LIMIT;
	const birthKey = (keys: PersonKeys, birthday: string | null) => (birthday ? `${keys.nameKey}|${birthday}` : "");

	return {
		add(id, guest) {
			const keys = personKeys(guest);
			const entry = byId.get(id) ?? { id, keys };
			entry.keys = keys;
			byId.set(id, entry);
			put(byPhone, guest.phoneE164, entry);
			put(byEmail, guest.email, entry);
			names.add(keys.nameKey);
			const birth = birthKey(keys, guest.birthday);
			if (birth) byBirth.set(birth, (byBirth.get(birth) ?? new Set<Entry>()).add(entry));
		},
		isSharedPhone: (phoneE164) => isShared(byPhone.get(phoneE164 ?? "")),
		find(guest) {
			const phones = byPhone.get(guest.phoneE164 ?? "");
			const keys = personKeys(guest);
			const samePhone = pick(phones, keys);
			if (samePhone) return { type: "same", id: samePhone.id, by: "phone" };
			const emails = byEmail.get(guest.email ?? "");
			const sameEmail = pick(emails, keys);
			if (sameEmail) return { type: "same", id: sameEmail.id, by: "email" };
			const ask = (reason: AskReason, entries: readonly Entry[]): MatchResult<Id> => ({
				type: "ask",
				reason,
				candidates: entries.slice(0, 10).map(({ id }) => id),
			});
			if (phones && !isShared(phones)) return ask("phone_other_name", first(phones));
			if (emails && !isShared(emails)) return ask("email_other_name", first(emails));
			const born = byBirth.get(birthKey(keys, guest.birthday));
			if (born) return ask("name_and_birthday", [...born]);
			return { type: "none", hasSameName: names.has(keys.nameKey) };
		},
	};
}
