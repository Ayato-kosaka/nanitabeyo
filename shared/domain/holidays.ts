/**
 * #2194 日本の祝日。
 *
 * 【設計】
 * - 店に祝日を入力させない（«祝日は日曜と同じ» を選ぶだけにする）ため、法律の規則から計算する。
 *   外の API に頼らないので、切れている端末でも同じ答えになる。
 * - 春分・秋分は前年 2 月の官報で正式に決まる。ここの式は 1980〜2099 年の暦の計算と一致する近似で、
 *   万一ずれた年は、その日だけ店の臨時営業（calendar_overrides）で上書きできる。
 * - 対象は現行の祝日法（2022 年以降）。それより前の年は動いた祝日があるので答えない。
 */
import { addDays, dayOfWeek } from "./serviceDate";

const pad = (n: number) => String(n).padStart(2, "0");

/** その月の n 回目の月曜日 */
function nthMonday(year: number, month: number, n: number): number {
	const first = dayOfWeek(`${year}-${pad(month)}-01`);
	return 1 + ((8 - first) % 7) + (n - 1) * 7;
}

const equinox = (year: number, base: number) =>
	Math.floor(base + 0.242194 * (year - 1980) - Math.floor((year - 1980) / 4));

const cache = new Map<number, ReadonlyMap<string, string>>();

/** その年の祝日（振替休日・国民の休日を含む）。日付 → 名前 */
export function japaneseHolidays(year: number): ReadonlyMap<string, string> {
	const cached = cache.get(year);
	if (cached) return cached;
	if (year < 2022 || year > 2099) return new Map();
	const base = new Map<string, string>();
	const add = (month: number, day: number, name: string) => base.set(`${year}-${pad(month)}-${pad(day)}`, name);
	add(1, 1, "元日");
	add(1, nthMonday(year, 1, 2), "成人の日");
	add(2, 11, "建国記念の日");
	add(2, 23, "天皇誕生日");
	add(3, equinox(year, 20.8431), "春分の日");
	add(4, 29, "昭和の日");
	add(5, 3, "憲法記念日");
	add(5, 4, "みどりの日");
	add(5, 5, "こどもの日");
	add(7, nthMonday(year, 7, 3), "海の日");
	add(8, 11, "山の日");
	add(9, nthMonday(year, 9, 3), "敬老の日");
	add(9, equinox(year, 23.2488), "秋分の日");
	add(10, nthMonday(year, 10, 2), "スポーツの日");
	add(11, 3, "文化の日");
	add(11, 23, "勤労感謝の日");

	const all = new Map(base);
	for (const date of base.keys()) {
		// 日曜の祝日は、そのあとの «祝日でない最初の日» が休みになる
		if (dayOfWeek(date) === 0) {
			let next = addDays(date, 1);
			while (base.has(next)) next = addDays(next, 1);
			all.set(next, "振替休日");
		}
		// 祝日に挟まれた平日
		const between = addDays(date, 1);
		if (!base.has(between) && base.has(addDays(date, 2)) && dayOfWeek(between) !== 0 && !all.has(between)) {
			all.set(between, "国民の休日");
		}
	}
	const sorted = new Map([...all].sort(([a], [b]) => (a < b ? -1 : 1)));
	cache.set(year, sorted);
	return sorted;
}

/** 祝日の名前。祝日でなければ null */
export function japaneseHolidayName(date: string): string | null {
	return japaneseHolidays(Number(date.slice(0, 4))).get(date) ?? null;
}
