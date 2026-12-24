import type {
	ChannelEventRecord,
	ChannelEvents,
	ChannelOverview,
	PracticeSite,
	PracticeSiteBooking,
	PracticeSiteInput,
} from "@shared/contracts/channels";
import type { LedgerCommand } from "@shared/domain/ledger/commands";
import { toServiceTime } from "@shared/domain/serviceDate";
import { ApiError } from "../../lib/api";
import { demoServer } from "../../offline/demo/localTransport";
import type { DemoRequest } from "../guests/demo";
import { newReservationCode } from "../ledger";

/**
 * #2194 お試しの店のグルメサイト。予約は «サーバー役» の台帳へ入れるので、開いている台帳にそのまま現れる。
 * 連携の状態と受信履歴は、この画面を開いている間だけ残る。
 */
const MEDIA = "お試しサイト A";
let status: "active" | "paused" | null = "active";
let isDown = false;
let lastSuccessMs: number | null = null;
let bookings: PracticeSiteBooking[] = [];
let events: ChannelEventRecord[] = [];

function note(booking: PracticeSiteBooking, nowMs: number, record: Partial<ChannelEventRecord> = {}) {
	lastSuccessMs = nowMs;
	events = [
		{
			id: crypto.randomUUID(),
			eventId: crypto.randomUUID(),
			receivedMs: nowMs,
			result: "processed",
			reason: null,
			externalId: booking.externalId,
			revision: booking.revision,
			status: booking.status,
			media: booking.media,
			startMs: booking.startMs,
			partySize: booking.partySize,
			reservationId: booking.reservationId,
			...record,
		},
		...events,
	];
}

async function act({ state, storeId, nowMs }: DemoRequest, input: PracticeSiteInput): Promise<void> {
	const write = (command: LedgerCommand, startMs: number) =>
		demoServer(storeId).actAsOther(
			command,
			toServiceTime(new Date(startMs), state.timeZone, state.settings.dayEndHour).serviceDate,
			MEDIA,
		);
	if (input.type === "outage") {
		isDown = input.isDown;
		return;
	}
	if (input.type === "book") {
		const id = crypto.randomUUID();
		const booking: PracticeSiteBooking = {
			externalId: `P-${newReservationCode()}`,
			revision: 1,
			status: "booked",
			media: MEDIA,
			startMs: input.startMs,
			partySize: input.partySize,
			childCount: 0,
			durationMinutes: null,
			seatTypeCode: null,
			courses: [],
			guest: { name: input.guestName, phoneE164: null, email: null, language: "ja" },
			request: input.request,
			reservationId: id,
			storeStatus: null,
		};
		const { outcome } = await write(
			{
				type: "reservation.create",
				id,
				code: newReservationCode(),
				source: "site_controller",
				sourceMedia: MEDIA,
				externalId: booking.externalId,
				startMs: input.startMs,
				partySize: input.partySize,
				details: { guestName: input.guestName, guestRequest: input.request },
				// サイトで成立した予約は、満席でも断れない。卓が無いまま台帳に出す
				override: "site_controller",
			},
			input.startMs,
		);
		const isIn = outcome !== "rejected";
		const saved = { ...booking, reservationId: isIn ? id : null };
		bookings = [saved, ...bookings];
		note(saved, nowMs, isIn ? {} : { result: "failed", reason: "rejected_by_ledger" });
		if (input.isSentTwice) note(saved, nowMs, { result: "ignored", reason: "duplicate" });
		return;
	}
	const before = bookings.find((row) => row.externalId === input.externalId);
	if (!before?.reservationId) throw new ApiError({ kind: "not_found", status: 404, code: "NOT_FOUND" });
	const id = before.reservationId;
	const revision = before.revision + 1;
	const next: PracticeSiteBooking =
		input.type === "cancel"
			? { ...before, revision, status: "cancelled" }
			: {
					...before,
					revision,
					startMs: input.startMs ?? before.startMs,
					partySize: input.partySize ?? before.partySize,
				};
	await write(
		input.type === "cancel"
			? { type: "reservation.action", id, action: "cancel", cancelledBy: "media" }
			: {
					type: "reservation.update",
					id,
					changes: { startMs: next.startMs, partySize: next.partySize },
					override: "site_controller",
				},
		before.startMs,
	);
	bookings = bookings.map((row) => (row === before ? next : row));
	note(next, nowMs);
	if (input.type === "change" && input.isOutOfOrder) {
		note(before, nowMs, { result: "ignored", reason: "older_revision" });
	}
}

export async function answerChannels(request: DemoRequest): Promise<unknown> {
	const { rest, method = "GET", body, nowMs } = request;
	const [, , what, part] = rest.split("/");
	const overview = (): ChannelOverview => ({
		siteController: status && {
			id: "demo",
			adapter: "practice",
			adapterName: "お試しのグルメサイト",
			mode: "mock",
			status: isDown && status === "active" ? "error" : status,
			createdMs: nowMs,
			lastSuccessMs,
			lastErrorMs: null,
			lastError: null,
			waitingInbound: 0,
			waitingOutbound: isDown ? 1 : 0,
			unmapped: 0,
		},
		adapters: [{ code: "practice", name: "お試しのグルメサイト", mode: "mock" }],
	});
	if (!what) return overview();
	if (what === "practice-site") {
		if (method === "POST") await act(request, body as PracticeSiteInput);
		return { isDown, bookings, inventory: [], seatTypes: [], courses: [] } satisfies PracticeSite;
	}
	if (part === "events") return { items: events, nextCursor: null } satisfies ChannelEvents;
	if (method === "POST") status = "active";
	else if (part === "status") {
		const next = (body as { status: "active" | "paused" | "disconnected" }).status;
		status = next === "disconnected" ? null : next;
	}
	return overview();
}
