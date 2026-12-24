/**
 * #2194 電話を試すための架空の店。試用の画面と台本のテスト（scenarios.ts）が同じ店を使う。
 *
 * 夜 17:00〜23:00（最終入店 21:30）、火曜定休、土日は昼 11:30〜14:00 も。枠 30 分、AI が受けるのは 8 名まで。
 */
import type { SeatingTable } from "../seating";
import type { VoiceStore } from "./types";

const EVERY_DAY_BUT_TUESDAY = [0, 1, 3, 4, 5, 6];

export const SAMPLE_STORE: VoiceStore = {
	id: "sample-store",
	name: "さくら食堂",
	nameReading: "サクラショクドウ",
	greetingExtra: null,
	timeZone: "Asia/Tokyo",
	dayEndHour: 29,
	slotMinutes: 30,
	periods: [
		{
			id: "lunch",
			name: "ランチ",
			daysOfWeek: [0, 6],
			startMinute: 11 * 60 + 30,
			endMinute: 14 * 60,
			lastEntryMinute: 13 * 60 + 30,
			isWebOpen: true,
		},
		{
			id: "dinner",
			name: "ディナー",
			daysOfWeek: EVERY_DAY_BUT_TUESDAY,
			startMinute: 17 * 60,
			endMinute: 23 * 60,
			lastEntryMinute: 21 * 60 + 30,
			isWebOpen: true,
		},
	],
	overrides: {},
	holidayRule: "as_weekday",
	maxParty: 8,
	maxDaysAhead: 90,
	confirmMode: "auto",
	seatTypes: [
		{ id: "table", name: "テーブル席", aliases: ["テーブル"] },
		{ id: "room", name: "個室", aliases: [] },
		{ id: "counter", name: "カウンター席", aliases: ["カウンター"] },
	],
	courses: [
		{
			id: "chef8",
			name: "おまかせ8品のコース",
			aliases: ["おまかせコース", "おまかせ"],
			itemCount: 8,
			priceAmount: 8000,
		},
		{ id: "season5", name: "季節の5品のコース", aliases: ["季節のコース", "季節"], itemCount: 5, priceAmount: 5000 },
	],
	ask: { children: "ask", seat: "skip", course: "skip", allergies: "ask" },
	facts: [
		{
			topic: "parking",
			keywords: ["駐車場", "駐車", "車で", "パーキング"],
			answer: "駐車場は店の前に3台ございます。",
		},
	],
	allowChange: true,
	allowCancel: true,
	cancelPolicy: null,
	isRecording: false,
};

export const SAMPLE_TABLES: readonly SeatingTable[] = [
	{ id: "T1", seatTypeId: "table", minParty: 1, maxParty: 4, priority: 1, isShared: false },
	{ id: "T2", seatTypeId: "table", minParty: 1, maxParty: 4, priority: 2, isShared: false },
	{ id: "T3", seatTypeId: "table", minParty: 2, maxParty: 6, priority: 3, isShared: false },
	{ id: "T4", seatTypeId: "table", minParty: 3, maxParty: 8, priority: 4, isShared: false },
	{ id: "P1", seatTypeId: "room", minParty: 2, maxParty: 8, priority: 9, isShared: false },
	{ id: "C1", seatTypeId: "counter", minParty: 1, maxParty: 6, priority: 5, isShared: true },
];
