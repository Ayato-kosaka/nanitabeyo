import type {
	MessageList,
	MessageRecord,
	MessageSettings,
	SendMessageInput,
	TestMessageResult,
} from "@shared/contracts/messaging";
import type { LedgerState, Reservation } from "@shared/domain/ledger/types";
import { maskRecipient, messageVars, renderMessage, type MessageKind } from "@shared/domain/messaging";
import type { Mutation } from "@shared/contracts/ledger";
import { TODAY } from "./test";

/** お客様への通知の API の相手。`openStore` と `openGuests` の両方で使う */
const NOW = Date.parse(`${TODAY}T18:00:00+09:00`);
const id = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, "0")}`;
export const SENDER = {
	name: "炭火焼鳥と土鍋ごはん 灯り 三軒茶屋駅前本店",
	phone: "03-0000-0000",
	address: "東京都見本区見本町 1-2-3",
};
export const SETTINGS: MessageSettings = {
	templates: [],
	remindEnabled: true,
	remindHoursBefore: 24,
	replyToEmail: null,
	store: SENDER,
	isPractice: true,
	sampleUrl: "https://example.com/m/m00000000000",
};

/** 送信した通知 1 通。`n` は «何時間前か» も兼ねる */
export const record = (
	n: number,
	row: Reservation,
	input: Partial<MessageRecord> & { kind: MessageKind },
): MessageRecord => {
	const vars = messageVars(
		{
			guestName: row.guestName,
			storeName: SENDER.name,
			storePhone: SENDER.phone,
			storeAddress: SENDER.address,
			timeZone: "Asia/Tokyo",
			startMs: row.startMs,
			partySize: row.partySize,
			courseNames: [],
			code: row.code,
			url: "https://example.com/m/…",
		},
		"ja",
	);
	return {
		id: id(700 + n),
		channel: "email",
		language: "ja",
		recipient: maskRecipient("hanako@example.com"),
		status: "sent",
		error: null,
		...renderMessage({ kind: input.kind, language: "ja" }, vars),
		createdMs: NOW - n * 3_600_000,
		sentMs: NOW - n * 3_600_000,
		resultMs: null,
		isPractice: true,
		isToldInApp: false,
		reservation: {
			id: row.id,
			code: row.code,
			guestName: row.guestName,
			startMs: row.startMs,
			serviceDate: row.serviceDate,
		},
		...input,
	};
};

type Ledger = { state: LedgerState; nowMs: () => number; apply: (command: Mutation["command"]) => unknown };
export class FakeMessages {
	records: MessageRecord[] = [];
	settings = SETTINGS;
	/** 画面が送った «送信» の内容。古い順 */
	readonly sent: SendMessageInput[] = [];
	/** アプリにログインしているお客様の予約。通知は、アプリ内通知にも届く */
	readonly appReservations = new Set<string>();
	private readonly ledger: Ledger;
	constructor(ledger: Ledger) {
		this.ledger = ledger;
	}
	/** 差し替えていない API なら undefined */
	answer(method: string, path: string, query: URLSearchParams, body: unknown): unknown {
		if (path === "/messages/templates" || path === "/messages/settings") return this.settings;
		if (path === "/messages/test") {
			const { to = "owner@example.com" } = body as { to?: string };
			return { to, isPractice: true } satisfies TestMessageResult;
		}
		if (path === "/messages/send" && method === "POST") return this.send(body as SendMessageInput);
		if (path === "/messages") {
			const reservationId = query.get("reservationId");
			const status = query.get("status")?.split(",");
			if (reservationId) return this.ofReservation(reservationId);
			return this.list(
				(row) => !status || (status.includes(row.status) && !(row.isToldInApp && row.status === "skipped")),
			);
		}
		if (path === "/reservations" && query.get("guestConfirmation") === "unanswered") {
			const reminded = new Set(this.records.filter((row) => row.kind === "reminder").map((row) => row.reservation?.id));
			const items = Object.values(this.ledger.state.reservations).filter(
				(row) => row.serviceDate === query.get("from") && row.guestConfirmedMs === null && reminded.has(row.id),
			);
			return { items, nextCursor: null };
		}
		return undefined;
	}
	private ofReservation(id: string): MessageList {
		return { ...this.list((row) => row.reservation?.id === id), isAppGuest: this.appReservations.has(id) };
	}
	private list(has: (row: MessageRecord) => boolean): MessageList {
		return { items: this.records.filter(has), nextCursor: null };
	}
	/** 本物の API と同じく、修正した宛先を予約に保存し、その予約の通知の一覧を返す */
	private send(input: SendMessageInput): MessageList {
		this.sent.push(input);
		const { reservationId, contact } = input;
		if (contact) {
			const { email, phoneE164 } = contact;
			this.ledger.apply({
				type: "reservation.update",
				id: reservationId,
				changes: {
					...(email !== undefined && { guestEmail: email }),
					...(phoneE164 !== undefined && { guestPhoneE164: phoneE164 }),
				},
			});
		}
		const row = this.ledger.state.reservations[reservationId];
		if (row) {
			// 台帳の現在の時刻で記録する。固定の時刻にすると、台帳より過去に送信した表示になる
			const nowMs = this.ledger.nowMs();
			this.records = [
				record(0, row, {
					id: input.requestId,
					kind: input.kind ?? "confirmed",
					recipient: row.guestEmail && maskRecipient(row.guestEmail),
					isPractice: this.settings.isPractice,
					createdMs: nowMs,
					sentMs: nowMs,
				}),
				...this.records,
			];
		}
		return this.ofReservation(reservationId);
	}
}
