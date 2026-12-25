/**
 * #2194 顧客の自動タグと、同じ人の見つけ方（正本）。一覧の絞り込み・詳細・台帳の 1 行が同じ基準で出す。
 *
 * 【設計】自動タグは保存しない。来店のたびに変わるので、保存すると «半年来ていない» が
 * 来た日にも残る。数えた回数と日付から、見るときに決める。
 */
import { areSamePerson } from "./import/person";

export const REGULAR_VISITS = 5;
export const LAPSED_DAYS = 180;
export const LAPSED_MIN_VISITS = 2;
export const BIRTHDAY_DAYS = 30;
export const REPEATED_NO_SHOWS = 2;
/** 本人から削除の依頼を受けてから、対応を終えるまでの日数 */
export const ERASE_DUE_DAYS = 14;

export const GUEST_AUTO_TAGS = ["regular", "lapsed", "birthday", "no_show", "first"] as const;
export type GuestAutoTag = (typeof GUEST_AUTO_TAGS)[number];

export type GuestNumbers = {
	/** 乗り換えの前の来店も足した回数 */
	visitCount: number;
	noShowCount: number;
	lastVisitMs: number | null;
	/** YYYY-MM-DD。年が分からない客は 1900 年で入っている */
	birthday: string | null;
};
const DAY = 86_400_000;

/** 次の誕生日まで何日か。2 月 29 日は、うるう年でない年は 2 月 28 日に祝う */
export function daysToBirthday(birthday: string, today: string): number {
	const [, month, day] = birthday.split("-").map(Number);
	const start = Date.parse(`${today}T00:00:00Z`);
	const year = Number(today.slice(0, 4));
	const on = (y: number) => {
		const lastDay = new Date(Date.UTC(y, month!, 0)).getUTCDate();
		return Date.UTC(y, month! - 1, Math.min(day!, lastDay));
	};
	const next = on(year) >= start ? on(year) : on(year + 1);
	return Math.round((next - start) / DAY);
}

export function autoTagsOf(guest: GuestNumbers, nowMs: number, today: string): GuestAutoTag[] {
	const tags: GuestAutoTag[] = [];
	if (guest.visitCount === 0) tags.push("first");
	const isLapsed =
		guest.visitCount >= LAPSED_MIN_VISITS &&
		guest.lastVisitMs !== null &&
		nowMs - guest.lastVisitMs > LAPSED_DAYS * DAY;
	if (isLapsed) tags.push("lapsed");
	else if (guest.visitCount >= REGULAR_VISITS) tags.push("regular");
	if (guest.birthday && daysToBirthday(guest.birthday, today) <= BIRTHDAY_DAYS) tags.push("birthday");
	if (guest.noShowCount >= REPEATED_NO_SHOWS) tags.push("no_show");
	return tags;
}

type Named = { id: string; name: string; nameKana: string | null };

/**
 * 同じ電話・メールの客のうち、この名前の人。家族や会社の番号で «別の人の好みとアレルギー» を
 * 出さないよう、名前が食い違う人には結び付けない（重複の候補として人に見せる）。
 * まとめた人は、名前ごとに同じ ID で渡す（どの名前で予約しても同じ人になる）。
 */
export function findSameGuest<T extends Named>(
	candidates: readonly T[],
	name: string | null,
	nameKana: string | null = null,
): T | null {
	// 名前を聞いていない予約は、その番号の客が 1 人だけのときに限る
	if (!name?.trim()) return new Set(candidates.map(({ id }) => id)).size === 1 ? candidates[0]! : null;
	const same = candidates.filter((guest) => areSamePerson(guest, { name, nameKana }));
	return same.find((guest) => guest.name.replace(/\s/g, "") === name.replace(/\s/g, "")) ?? same[0] ?? null;
}
