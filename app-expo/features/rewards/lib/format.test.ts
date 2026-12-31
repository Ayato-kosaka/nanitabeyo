import i18n from "@/lib/i18n";
import { currentMonth, isRewardOpen, rewardDaysLeft, rewardFormat, shiftMonth } from "./format";

jest.mock("@/hooks/useLocale", () => ({ useLocale: () => ({ locale: "ja-JP" }) }));

const NOW = Date.parse("2026-12-30T12:00:00Z");
const HOUR = 3_600_000;
const reward = (hours: number, totalMinor = 1234, currency = "JPY") => ({
	totalMinor,
	currency,
	endsMs: NOW + hours * HOUR,
	periodDays: 30,
});

beforeAll(() => {
	jest.useFakeTimers().setSystemTime(NOW);
});
afterAll(() => {
	jest.useRealTimers();
	i18n.locale = "ja-JP";
});

describe("報酬の残りの日数", () => {
	it.each([
		[24 * 12, 12],
		[24 * 11 + 1, 12],
		[24, 1],
		[1, 1],
	])("あと %i 時間は、残り %i 日", (hours, days) => {
		expect(rewardDaysLeft(reward(hours), NOW)).toBe(days);
	});

	it("終わりの時刻を過ぎた報酬は、出さない", () => {
		expect(isRewardOpen(reward(1), NOW)).toBe(true);
		expect(isRewardOpen(reward(0), NOW)).toBe(false);
	});

	it("報酬の項目が無い場合も、出さない", () => {
		expect(isRewardOpen(null, NOW)).toBe(false);
		expect(isRewardOpen(undefined, NOW)).toBe(false);
	});

	it("終わりの時刻だけがあって額が無い応答では、«NaN円» と出さない", () => {
		const { totalMinor: _totalMinor, ...withoutAmount } = reward(1);
		expect(isRewardOpen(withoutAmount as ReturnType<typeof reward>, NOW)).toBe(false);
	});
});

describe("報酬の書き方", () => {
	it("日本語の書き方", () => {
		i18n.locale = "ja-JP";
		const format = rewardFormat("ja-JP");
		expect(format.amount(reward(288))).toBe("1,234円");
		expect(format.pin(reward(288))).toBe("報酬の合計\n1,234円");
		expect(format.headline(reward(288))).toBe("報酬の合計 1,234円・残り12日");
	});

	it("1 件で全額を受け取れると読まれない書き方にする", () => {
		i18n.locale = "ja-JP";
		const format = rewardFormat("ja-JP");
		expect(format.summary(reward(288))).toBe("合計 1,234円を投稿した人で分配・残り12日");
		expect(format.rewardSplit(reward(288))).toBe("報酬 1,234円を投稿した人で分配");
	});

	it.each(["ja-JP", "en-US", "ko-KR", "zh-CN", "es-ES", "fr-FR", "hi-IN", "ar-SA"])(
		"ピンの文字は、%s でも «合計» と金額の 2 行にする",
		(locale) => {
			i18n.locale = locale;
			const format = rewardFormat(locale);
			const [words, amount, ...rest] = format.pin(reward(288)).split("\n");
			expect(words).toMatch(/^[\p{L}\p{M} ]+$/u);
			expect([amount, ...rest]).toEqual([format.amount(reward(288))]);
		},
	);

	it.each(["ja-JP", "en-US", "ko-KR", "zh-CN", "es-ES", "fr-FR", "hi-IN", "ar-SA"])(
		"地図の下のタイルは、%s でも «合計» と «額・残りの日数» の 2 行にし、額を先に書く",
		(locale) => {
			i18n.locale = locale;
			const format = rewardFormat(locale);
			const [words, rest, ...more] = format.tile(reward(288));
			expect(words).toBe(format.pin(reward(288)).split("\n")[0]);
			expect(rest!.startsWith(format.amount(reward(288)))).toBe(true);
			expect(rest!.endsWith(format.left(reward(288)))).toBe(true);
			expect(more).toEqual([]);
		},
	);

	it("英語は単数と複数を書き分ける", () => {
		i18n.locale = "en-US";
		const format = rewardFormat("en-US");
		expect(format.headline(reward(288))).toBe("Total reward ¥1,234 · 12 days left");
		expect(format.left(reward(3))).toBe("1 day left");
	});

	it("円以外の通貨は、最小単位の桁を直して出す", () => {
		i18n.locale = "en-US";
		expect(rewardFormat("en-US").amount(reward(288, 1234, "USD"))).toBe("$12.34");
	});
});

describe("投稿 1 件の状態", () => {
	it.each([
		["running", "見込み・残り12日"],
		["confirmed", "確定"],
		["paid", "振込済み"],
	] as const)("%s は «%s»", (state, text) => {
		i18n.locale = "ja-JP";
		expect(rewardFormat("ja-JP").state({ state, endsMs: NOW + 288 * HOUR })).toBe(text);
	});
});

describe("月と日付", () => {
	it("年をまたいで前後の月へ動く", () => {
		expect(shiftMonth("2027-01", -1)).toBe("2026-12");
		expect(shiftMonth("2026-12", 1)).toBe("2027-01");
	});

	it("今月は、日本の時刻で決める", () => {
		expect(currentMonth(Date.parse("2026-12-31T14:59:59Z"))).toBe("2026-12");
		expect(currentMonth(Date.parse("2026-12-31T15:00:00Z"))).toBe("2027-01");
	});

	it("端末の時刻の設定で、日付がずれない", () => {
		const format = rewardFormat("ja-JP");
		expect(format.month("2027-01")).toBe("2027年1月");
		expect(format.fullDate("2026-12-15")).toBe("2026年12月15日");
	});
});
