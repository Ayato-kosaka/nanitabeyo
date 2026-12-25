/**
 * 日付の選択で、客が何月かを見失わないことを固定する。
 *
 * - 帯の見出しに、左端に見えている日の年月を表示し続ける
 * - 年月を押すと月のカレンダーが開き、離れた日を直接選べる。休業の日と受付の外の日は選べない
 */
import { act } from "react";
import TestRenderer from "react-test-renderer";
import { DayPicker } from "@/features/booking/components/DayPicker";
import type { BookingApi } from "@/features/booking/hooks/useBookingApi";
import i18n from "@/lib/i18n";

jest.mock("react-native-safe-area-context", () => ({
	useSafeAreaInsets: () => ({ top: 0, bottom: 0, left: 0, right: 0 }),
}));
jest.mock("lucide-react-native", () => new Proxy({}, { get: () => () => null }));
jest.mock("@/hooks/useLocale", () => ({ useLocale: () => ({ locale: "ja-JP" }) }));
jest.mock("@/hooks/useHaptics", () => ({
	useHaptics: () => ({ selectionChanged: jest.fn(), lightImpact: jest.fn() }),
}));

const STATES: Record<string, string> = { "2026-12-30": "closed", "2027-01-08": "few" };
const calendar = jest.fn((_key: string, _party: object, { from, to }: { from: string; to: string }) =>
	Promise.resolve({
		days: Object.entries(STATES)
			.filter(([date]) => date >= from && date <= to)
			.map(([date, state]) => ({ date, state })),
	}),
);

let tree: TestRenderer.ReactTestRenderer;
const onChange = jest.fn();
const open = async () => {
	await act(async () => {
		tree = TestRenderer.create(
			<DayPicker
				api={{ calendar } as unknown as BookingApi}
				storeKey="sample"
				party={{ partySize: 2, childCount: 0 }}
				firstDate="2026-12-25"
				lastDate="2027-01-23"
				value="2026-12-26"
				onChange={onChange}
			/>,
		);
	});
};
const find = (testID: string) => tree.root.findAll((node) => node.props.testID === testID);
const press = (testID: string) =>
	act(async () =>
		find(testID)
			.find((node) => node.props.onPress)!
			.props.onPress(),
	);
const labelOf = (testID: string) =>
	find(testID).find((node) => node.props.accessibilityLabel)?.props.accessibilityLabel;

beforeAll(() => {
	(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
	i18n.locale = "ja-JP";
});
beforeEach(() => jest.clearAllMocks());
afterEach(() => act(() => tree.unmount()));

it("横に送ると、見出しの年月が、左端に見えている日の月へ変わる", async () => {
	await open();
	expect(labelOf("booking-month")).toContain("2026年12月");
	const strip = find("booking-days").find((node) => node.props.onScroll)!;
	const { length } = strip.props.getItemLayout(null, 0);
	act(() => strip.props.onScroll({ nativeEvent: { contentOffset: { x: length * 8 } } }));
	expect(labelOf("booking-month")).toContain("2027年1月");
});

it("年月を押すと月のカレンダーが開き、翌月の日を直接選べる", async () => {
	await open();
	await press("booking-month");
	await press("booking-month-next");
	expect(labelOf("booking-month-day-2027-01-08")).toMatch(/1月8日.*残りわずか/);
	await press("booking-month-day-2027-01-08");
	expect(onChange).toHaveBeenCalledWith("2027-01-08");
	expect(find("booking-month-sheet")).toHaveLength(0);
});

it("休業の日と受付の外の日は、カレンダーから選べない", async () => {
	await open();
	await press("booking-month");
	const isDisabled = (date: string) =>
		find(`booking-month-day-${date}`).some((node) => node.props.accessibilityState?.disabled === true);
	expect(["2026-12-01", "2026-12-30", "2026-12-29"].map(isDisabled)).toEqual([true, true, false]);
});
