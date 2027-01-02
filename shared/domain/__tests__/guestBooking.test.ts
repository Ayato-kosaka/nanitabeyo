import { test } from "node:test";
import { strict as assert } from "node:assert";
import { z } from "zod";
import { guestEmailSchema } from "../../contracts/ledger";
import {
	bookingLinkPath,
	bookingSteps,
	clampParty,
	coursesForParty,
	googleCalendarUrl,
	outlookCalendarUrl,
	guestClock,
	isEmail,
	isEmailLike,
	nearestOpenSlots,
	openSlotsByMeal,
	readBookingLink,
	remainingUntil,
	splitPhone,
	toAllergyList,
	toIcs,
	toPhoneE164,
	type CalendarEntry,
} from "../guestBooking";

const slot = (clock: string, isAvailable = true) => {
	const [hour, minute] = clock.split(":").map(Number);
	return { startMs: 0, minute: hour * 60 + minute, isAvailable };
};
const clocks = (slots: readonly { minute: number }[]) =>
	slots.map(({ minute }) => `${Math.floor(minute / 60)}:${String(minute % 60).padStart(2, "0")}`);

test("空いている時刻だけを昼と夜に分け、空きの無い側は出さない", () => {
	const day = [slot("11:30"), slot("12:00", false), slot("15:45"), slot("16:00"), slot("25:30")];
	assert.deepEqual(
		openSlotsByMeal(day).map(({ meal, slots }) => [meal, clocks(slots)]),
		[
			["lunch", ["11:30", "15:45"]],
			["dinner", ["16:00", "25:30"]],
		],
	);
	assert.deepEqual(
		openSlotsByMeal([slot("12:00", false), slot("19:00")]).map(({ meal }) => meal),
		["dinner"],
	);
	assert.deepEqual(openSlotsByMeal([slot("19:00", false)]), []);
});

test("満席の時刻に近い空きを、近い順に選んで時刻の順に見せる", () => {
	const day = [slot("17:00"), slot("18:45"), slot("19:00", false), slot("20:15"), slot("21:00")];
	assert.deepEqual(clocks(nearestOpenSlots(day, 19 * 60, 2)), ["18:45", "20:15"]);
	// 同じ近さなら早いほう
	assert.deepEqual(clocks(nearestOpenSlots([slot("18:30"), slot("19:30")], 19 * 60, 1)), ["18:30"]);
	assert.deepEqual(nearestOpenSlots([slot("19:00", false)], 19 * 60, 2), []);
	// 渡した配列の順を変えない（画面の時刻の並びが動く）
	assert.deepEqual(clocks(day), ["17:00", "18:45", "19:00", "20:15", "21:00"]);
});

test("選ぶものが無い店では «席かコース» の画面を飛ばす", () => {
	const course = { minParty: 2, maxParty: 6 };
	assert.deepEqual(bookingSteps({ courses: [], seatTypes: [] }, 2), ["time", "contact"]);
	assert.deepEqual(bookingSteps({ courses: [], seatTypes: ["テーブル"] }, 2), ["time", "contact"]);
	assert.deepEqual(bookingSteps({ courses: [], seatTypes: ["テーブル", "個室"] }, 2), ["time", "course", "contact"]);
	assert.deepEqual(bookingSteps({ courses: [course], seatTypes: [] }, 2), ["time", "course", "contact"]);
	// その人数で頼めるコースが無ければ、開いても選べない
	assert.deepEqual(bookingSteps({ courses: [course], seatTypes: [] }, 1), ["time", "contact"]);
	assert.deepEqual(coursesForParty([course], 7), []);
	assert.equal(clampParty(1, course), 2);
	assert.equal(clampParty(9, course), 6);
});

test("仮押さえの残りは切り上げで数え、0 になったら終わり", () => {
	assert.deepEqual(remainingUntil(600_000, 0), { isOver: false, isShort: false, minutes: 10, seconds: 0 });
	assert.deepEqual(remainingUntil(600_000, 500_500), { isOver: false, isShort: true, minutes: 1, seconds: 40 });
	assert.deepEqual(remainingUntil(600_000, 599_900), { isOver: false, isShort: true, minutes: 0, seconds: 1 });
	assert.deepEqual(remainingUntil(600_000, 700_000), { isOver: true, isShort: true, minutes: 0, seconds: 0 });
});

const entry: CalendarEntry = {
	uid: "ABC123@nanitabeyo",
	title: "見本酒場, 2 名",
	startMs: Date.UTC(2026, 11, 25, 10, 0),
	endMs: Date.UTC(2026, 11, 25, 12, 0),
	location: "東京都千代田区; 1 階",
	details: "予約の番号 ABC123\nhttps://example.com/m/x",
};

test("カレンダーのファイルは、区切りの字を逃がし、1 行 75 オクテットに収める", () => {
	const ics = toIcs({ ...entry, details: "とても長い説明".repeat(20) }, Date.UTC(2026, 11, 1));
	const lines = ics.split("\r\n");
	assert.ok(lines.every((line) => Buffer.byteLength(line) <= 75));
	assert.ok(ics.includes("DTSTART:20261225T100000Z\r\nDTEND:20261225T120000Z"));
	assert.ok(ics.includes("SUMMARY:見本酒場\\, 2 名"));
	assert.ok(ics.includes("LOCATION:東京都千代田区\\; 1 階"));
	assert.ok(toIcs(entry, 0).includes("ABC123\\nhttps"));
	assert.ok(ics.endsWith("END:VCALENDAR\r\n"));
	assert.ok(!toIcs({ ...entry, location: null }, 0).includes("LOCATION"));
});

test("Google カレンダーの URL に、日時と場所が入る", () => {
	const url = new URL(googleCalendarUrl(entry));
	assert.equal(url.searchParams.get("dates"), "20261225T100000Z/20261225T120000Z");
	assert.equal(url.searchParams.get("location"), entry.location);
	assert.equal(new URL(googleCalendarUrl({ ...entry, location: null })).searchParams.has("location"), false);
});

test("Outlook の予定表の URL に、日時と場所が入り、空白を + で渡さない", () => {
	const text = outlookCalendarUrl(entry);
	assert.ok(!text.includes("+"));
	const { searchParams } = new URL(text);
	assert.equal(searchParams.get("startdt"), "2026-12-25T10:00:00.000Z");
	assert.equal(searchParams.get("subject"), entry.title);
	assert.equal(searchParams.get("body"), entry.details);
	assert.equal(new URL(outlookCalendarUrl({ ...entry, location: null })).searchParams.has("location"), false);
});

test("電話は国番号を付けて保存し、欄に戻すと打ったとおりになる", () => {
	assert.equal(toPhoneE164("JP", "０９０-0000-0000"), "+819000000000");
	assert.equal(toPhoneE164("JP", "03 0000 1234"), "+81300001234");
	assert.equal(toPhoneE164("TW", "0912 000 000"), "+886912000000");
	// 選択肢に無い国は + から
	assert.equal(toPhoneE164("JP", "+39 06 0000 0000"), "+390600000000");
	for (const wrong of ["", "090-0000-000", "090-0000-00000", "+0123", "電話なし"]) {
		assert.equal(toPhoneE164("JP", wrong), null, wrong);
	}
	assert.deepEqual(splitPhone("+819000000000"), { region: "JP", local: "09000000000" });
	// 86（中国）と 886（台湾）・81 と 852 を取り違えない
	assert.deepEqual(splitPhone("+886912000000"), { region: "TW", local: "912000000" });
	assert.equal(splitPhone("+390600000000"), null);
});

test("メールは書き間違いだけを止める", () => {
	assert.deepEqual(["a@example.com", " a.b+c@example.co.jp ", "a@example", "a example.com", ""].map(isEmailLike), [
		true,
		true,
		false,
		false,
		false,
	]);
});

test("#2267 メールアドレスの検査は、API の契約と同じ結果になる（画面だけが受け付けると、保存に失敗する）", () => {
	const refused = ["a..b@example.com", "a.@example.com", ".a@example.com", "ａ@example.com", "a@例え.jp", "a@-x.com"];
	const accepted = ["a@example.com", "a.b+c@mail.example.co.jp", "o'neil@example.com", "a_b-c@example.com"];
	for (const text of [...refused, ...accepted, "a@example", "a b@example.com", ""]) {
		assert.equal(isEmail(text), z.string().email().safeParse(text).success, text);
		assert.equal(isEmail(text), guestEmailSchema.safeParse(text).success, text);
	}
	assert.deepEqual(
		accepted.map(isEmail),
		accepted.map(() => true),
	);
	assert.deepEqual(refused.slice(0, 5).map(isEmail), [false, false, false, false, false]);
	assert.equal(guestEmailSchema.safeParse(`${"a".repeat(250)}@example.com`).success, false);
});

test("深夜の時刻は «翌» と 24 時までの時刻に分ける", () => {
	assert.deepEqual(guestClock(19 * 60), { clock: "19:00", isNextDay: false });
	assert.deepEqual(guestClock(25 * 60 + 30), { clock: "1:30", isNextDay: true });
	assert.deepEqual(guestClock(24 * 60), { clock: "0:00", isNextDay: true });
});

test("予約ページの URL は、作った条件をそのまま読み戻せる。壊れた値は無かったことにする", () => {
	const id = "11111111-1111-4111-8111-111111111111";
	const link = {
		entryCode: "ab12cd",
		dishMediaId: id,
		fromStoreId: id,
		isFromStoreSite: true,
		date: "2026-12-25",
		minute: 1140,
		partySize: 3,
	};
	const path = bookingLinkPath("shokudo-1", { ...link, language: "en" });
	assert.ok(path.startsWith("/r/shokudo-1?") && path.endsWith("lang=en"));
	assert.deepEqual(readBookingLink(path.split("?")[1]), link);
	assert.equal(bookingLinkPath("shokudo-1"), "/r/shokudo-1");
	assert.deepEqual(readBookingLink("e=A&post=x&date=12/25&time=9999&party=0"), {
		entryCode: null,
		dishMediaId: null,
		fromStoreId: null,
		isFromStoreSite: false,
		date: null,
		minute: null,
		partySize: null,
	});
});

test("アレルギーは台帳の日本語で残し、書き足した品と重ねない", () => {
	assert.deepEqual(toAllergyList(["shrimp", "egg"], "えび、キウイ, "), ["えび", "卵", "キウイ"]);
	assert.deepEqual(toAllergyList([], "  "), []);
});
