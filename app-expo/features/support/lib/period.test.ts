import { countedDays, supportDays, supportPhase } from "./period";

jest.mock("@/hooks/useLocale", () => ({ useLocale: () => ({ locale: "ja-JP" }) }));

const DAY = 86_400_000;
const START = Date.parse("2026-12-01T00:00:00+09:00");
const support = { startsOn: "2026-12-01", endsOn: "2026-12-30", endsMs: START + 30 * DAY };

it("集計の日数は、初日と最終日を含む", () => {
	expect(supportDays(support)).toBe(30);
});

it.each([
	["支払った直後", START + 1000, 1],
	["3 日目の途中", START + 2.5 * DAY, 2],
	["18 日が過ぎた後", START + 18.2 * DAY, 18],
	["終了の後", START + 40 * DAY, 30],
])("数えた日数: %s", (_name, now, days) => {
	expect(countedDays(support, now)).toBe(days);
});

it("期間が終わってから、分配か返金が決まるまでは、集計中とする", () => {
	expect(supportPhase({ status: "running", endsMs: support.endsMs }, support.endsMs - 1)).toBe("running");
	expect(supportPhase({ status: "running", endsMs: support.endsMs }, support.endsMs)).toBe("settling");
	expect(supportPhase({ status: "refunded", endsMs: support.endsMs }, support.endsMs + DAY)).toBe("refunded");
});
