import type { CreateHandoverInput, HandoverNote, UpdateHandoverInput } from "@shared/contracts/booking";
import type { CalendarSaveInput, StoreCalendar } from "@shared/contracts/stores";
import { DEMO_STAFF } from "@shared/domain/ledger/demo";
import type { LedgerState } from "@shared/domain/ledger/types";
import { TODAY } from "./test";

/** 台帳のまわりの API（申し送り・ネット受付の停止）。形は shared/contracts が正 */
export class DailyData {
	notes: HandoverNote[];
	private entries: StoreCalendar["entries"] = [];

	constructor(
		kind: string,
		private readonly nowMs: () => number,
	) {
		this.notes = kind === "many" ? sampleNotes(nowMs()) : kind === "one" ? sampleNotes(nowMs()).slice(0, 1) : [];
	}

	/** undefined なら、この API ではない */
	answer(method: string, path: string, query: URLSearchParams, body: unknown): unknown {
		if (path === "/handover-notes" && method === "GET") {
			const date = query.get("date")!;
			return {
				items: this.notes
					.filter((note) => note.serviceDate <= date && date <= (note.showUntil ?? note.serviceDate))
					.sort((a, b) => Number(b.isPinned) - Number(a.isPinned) || b.createdMs - a.createdMs),
			};
		}
		if (path === "/handover-notes") return this.create(body as CreateHandoverInput);
		const [, noteId, read] = path.match(/^\/handover-notes\/([^/]+)(\/read)?$/) ?? [];
		if (noteId) {
			if (method === "DELETE") {
				this.notes = this.notes.filter((note) => note.id !== noteId);
				return null;
			}
			const reader = { name: DEMO_STAFF[0]!.name, readMs: this.nowMs() };
			return this.change(noteId, (note) =>
				read
					? { ...note, isReadByMe: true, readBy: [...note.readBy, reader] }
					: { ...note, ...(body as UpdateHandoverInput), updatedMs: this.nowMs() },
			);
		}
		if (path === "/special-days" && method === "GET") {
			return { today: TODAY, holidayRule: "as_weekday", entries: this.entries, days: [] } satisfies StoreCalendar;
		}
		if (path === "/special-days") return this.stop(body as CalendarSaveInput);
		if (path === "/special-days/remove") {
			const { ids } = body as { ids: string[] };
			this.entries = this.entries.filter((entry) => !ids.includes(entry.id));
			return null;
		}
		return undefined;
	}
	/** 台帳の写しに入る形 */
	overrides(): LedgerState["overrides"] {
		return this.entries.map(({ kind, startMinute, endMinute, seatTypeId }) => ({
			kind,
			startMinute,
			endMinute,
			seatTypeId,
		}));
	}

	private create(input: CreateHandoverInput): HandoverNote {
		const known = this.notes.find((note) => note.id === input.id);
		if (known) return known;
		const nowMs = this.nowMs();
		const note = {
			...input,
			authorName: "宇佐美 千歳",
			createdMs: nowMs,
			updatedMs: nowMs,
			isReadByMe: false,
			readBy: [],
		};
		this.notes.push(note);
		return note;
	}
	private change(id: string, change: (note: HandoverNote) => HandoverNote): HandoverNote {
		this.notes = this.notes.map((note) => (note.id === id ? change(note) : note));
		return this.notes.find((note) => note.id === id)!;
	}
	private stop({ dates, kind, slots = [], seatTypeId = null }: CalendarSaveInput): { ids: string[] } {
		const added = slots.map((slot) => ({
			id: crypto.randomUUID(),
			seriesId: null,
			serviceDate: dates[0]!,
			kind,
			...slot,
			seatTypeId,
			note: null,
			publicNote: null,
		}));
		this.entries = [...this.entries.filter((entry) => entry.seatTypeId !== seatTypeId), ...added];
		return { ids: added.map((entry) => entry.id) };
	}
}

const HOUR = 3_600_000;
const sampleNotes = (nowMs: number): HandoverNote[] => [
	{
		id: "3b0f6c1e-90f2-4a35-8f5a-0a5f5f3f1c01",
		serviceDate: TODAY,
		showUntil: null,
		servicePeriodId: null,
		body: "19:30 の団体のお客様に、えび・かにアレルギーの方が 2 名いらっしゃいます。前菜は別皿で提供し、揚げ油も分けてください。担当は高橋です。",
		isPinned: true,
		authorName: "田中",
		createdMs: nowMs - 5 * HOUR,
		updatedMs: nowMs - 5 * HOUR,
		isReadByMe: false,
		readBy: [{ name: "高橋", readMs: nowMs - 2 * HOUR }],
	},
	{
		id: "3b0f6c1e-90f2-4a35-8f5a-0a5f5f3f1c02",
		serviceDate: TODAY,
		showUntil: "2026-12-27",
		servicePeriodId: null,
		body: "T4 の椅子 1 脚が修理中です。",
		isPinned: false,
		authorName: "髙橋 万里子（ホール責任者）",
		createdMs: nowMs - 3 * HOUR,
		updatedMs: nowMs - 1 * HOUR,
		isReadByMe: true,
		readBy: [
			{ name: "宇佐美 千歳", readMs: nowMs - HOUR },
			{ name: "小林", readMs: nowMs - HOUR },
		],
	},
];
