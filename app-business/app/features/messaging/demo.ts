import type {
	CustomTemplate,
	MessageList,
	MessageRecord,
	MessageSettings,
	MessageSettingsInput,
	SaveTemplateInput,
	SendMessageInput,
	TemplateKey,
	TestMessageInput,
	TestMessageResult,
} from "@shared/contracts/messaging";
import type { LedgerState, Reservation } from "@shared/domain/ledger/types";
import {
	chooseChannel,
	defaultText,
	maskRecipient,
	MESSAGE_CHANNELS,
	messageLanguageOf,
	messageVars,
	renderMessage,
	smsSize,
	type MessageChannel,
	type MessageKind,
} from "@shared/domain/messaging";
import { ApiError } from "../../lib/api";
import { demoServer } from "../../offline/demo/localTransport";
import type { DemoRequest } from "../guests/demo";
import { failedMessageOf } from "./resendable";

/**
 * #2267 見本の店舗の通知。予約の台帳から組み立てる（別に持つと、予約の内容と食い違う）。
 * 保存した文面と再送信の記録は、この画面を開いている間だけ残る。実際には送信しない
 */
const MINUTE = 60_000;
const REMIND_HOURS = 24;
/** 実際の確認ページと同じ長さの見本。SMS の文字数と通数の計算に使う */
const samplePage = () => `${location.origin}/m/${"x".repeat(16)}`;

type Memory = {
	settings: Pick<MessageSettings, "remindEnabled" | "remindHoursBefore" | "replyToEmail">;
	templates: CustomTemplate[];
	sent: MessageRecord[];
	requestIds: Set<string>;
};
const memories = new Map<string, Memory>();
function memoryOf(storeId: string): Memory {
	const known = memories.get(storeId);
	if (known) return known;
	const created: Memory = {
		settings: { remindEnabled: true, remindHoursBefore: REMIND_HOURS, replyToEmail: null },
		templates: [],
		sent: [],
		requestIds: new Set(),
	};
	memories.set(storeId, created);
	return created;
}

/** 通知をサイトや取り込み元が行う予約と、店頭で受け付けたお客様には送信しない（API の isOurGuest と同じ区分） */
const isOurGuest = (row: Reservation) => !["site_controller", "walk_in", "import"].includes(row.source);
const contactOf = (row: Reservation) => ({ email: row.guestEmail, phoneE164: row.guestPhoneE164 });

type Plan = { kind: MessageKind; atMs: number; channel?: MessageChannel };

function recordOf(
	request: DemoRequest,
	state: LedgerState,
	row: Reservation,
	{ kind, atMs, channel }: Plan,
): MessageRecord {
	const target = chooseChannel(contactOf(row), channel);
	const language = messageLanguageOf(row.guestLanguage);
	const by = target?.channel ?? "sms";
	const custom = memoryOf(request.store.id).templates.find(
		(one) => one.kind === kind && one.channel === by && one.language === language,
	);
	const text = renderMessage(
		{ kind, channel: by, language },
		messageVars(
			{
				guestName: row.guestName,
				storeName: request.store.name,
				storePhone: null,
				storeAddress: null,
				timeZone: state.timeZone,
				startMs: row.startMs,
				partySize: row.partySize,
				courseNames: (state.courseLines[row.id] ?? []).map((line) => line.name),
				code: row.code,
				url: samplePage(),
			},
			language,
			by,
		),
		custom ?? defaultText(kind, by, language),
	);
	return {
		id: `${row.id}:${kind}`,
		kind,
		channel: by,
		language,
		recipient: target && maskRecipient(target.channel, target.to),
		status: target ? "delivered" : "skipped",
		error: target ? null : "no_contact",
		subject: text.subject,
		body: text.body,
		createdMs: atMs,
		sentMs: target && atMs,
		resultMs: target && atMs + MINUTE,
		segments: target?.channel === "sms" ? smsSize(text.body).segments : null,
		isPractice: false,
		reservation: {
			id: row.id,
			code: row.code,
			guestName: row.guestName,
			startMs: row.startMs,
			serviceDate: row.serviceDate,
		},
	};
}

/** その日の予約に、これまでに送信した通知。新しい順 */
function recordsOf(request: DemoRequest, state: LedgerState): MessageRecord[] {
	const failed = new Map(
		Object.values(state.inbox)
			.filter((item) => item.kind === "delivery_failed")
			.map((item) => [`${item.reservationId}:${String(item.payload.messageKind)}`, failedMessageOf(item.payload)]),
	);
	const records = Object.values(state.reservations).flatMap((row) => {
		if (!isOurGuest(row) || row.serviceDate !== state.serviceDate) return [];
		const remindMs = row.startMs - REMIND_HOURS * 60 * MINUTE;
		const plans: Plan[] = [
			{ kind: row.status === "requested" ? "requested" : "confirmed", atMs: row.createdMs + MINUTE },
		];
		if (row.status !== "requested" && row.createdMs < remindMs && (row.cancelledMs ?? Infinity) > remindMs) {
			plans.push({ kind: "reminder", atMs: remindMs });
		}
		if (row.cancelledMs !== null) plans.push({ kind: "cancelled", atMs: row.cancelledMs + MINUTE });
		return plans
			.filter((plan) => plan.atMs <= request.nowMs)
			.map((plan) => {
				const record = recordOf(request, state, row, plan);
				const problem = failed.get(`${row.id}:${plan.kind}`);
				return problem ? { ...record, status: problem.status, error: problem.error } : record;
			});
	});
	const { sent } = memoryOf(request.store.id);
	return [...sent.filter((record) => state.reservations[record.reservation?.id ?? ""]), ...records].sort(
		(a, b) => b.createdMs - a.createdMs,
	);
}

const invalid = (code: string) => new ApiError({ kind: "invalid", status: 422, code });

async function send(request: DemoRequest, input: SendMessageInput): Promise<MessageList> {
	const server = demoServer(request.store.id);
	const memory = memoryOf(request.store.id);
	const before = (await server.dayOf(input.reservationId))?.reservations[input.reservationId];
	if (!before) throw new ApiError({ kind: "not_found", status: 404, code: "RESERVATION_NOT_FOUND" });
	const kind =
		input.kind ??
		({ confirmed: "confirmed", requested: "requested", cancelled: "cancelled" } as const)[before.status as "confirmed"];
	if (!kind || before.startMs <= request.nowMs) throw invalid("MESSAGE_NOT_SENDABLE");
	const { email, phoneE164 } = input.contact ?? {};
	const next = chooseChannel(
		{
			email: email === undefined ? before.guestEmail : email,
			phoneE164: phoneE164 === undefined ? before.guestPhoneE164 : phoneE164,
		},
		input.channel,
	);
	if (!next || (input.channel && next.channel !== input.channel)) throw invalid("MESSAGE_NO_CONTACT");
	if (input.contact) {
		await server.actAsOther(
			{
				type: "reservation.update",
				id: before.id,
				changes: {
					...(email !== undefined && { guestEmail: email }),
					...(phoneE164 !== undefined && { guestPhoneE164: phoneE164 }),
				},
			},
			before.serviceDate,
		);
	}
	const state = (await server.dayOf(before.id))!;
	if (!memory.requestIds.has(input.requestId)) {
		memory.requestIds.add(input.requestId);
		const record = recordOf(request, state, state.reservations[before.id]!, {
			kind,
			atMs: request.nowMs,
			channel: input.channel,
		});
		memory.sent.unshift({ ...record, id: input.requestId, status: "sent", resultMs: null, isPractice: true });
	}
	return listOf(request, state, before.id);
}

function listOf(request: DemoRequest, state: LedgerState, reservationId?: string): MessageList {
	const { status, limit } = request.query ?? {};
	const statuses = status ? String(status).split(",") : null;
	const items = recordsOf(request, state).filter(
		(record) =>
			(!reservationId || record.reservation?.id === reservationId) && (!statuses || statuses.includes(record.status)),
	);
	return { items: items.slice(0, Number(limit ?? 50)), nextCursor: null };
}

function settingsOf({ store }: DemoRequest): MessageSettings {
	const { settings, templates } = memoryOf(store.id);
	return {
		...settings,
		templates,
		store: { name: store.name, phone: null, address: null },
		isPractice: true,
		practiceChannels: MESSAGE_CHANNELS,
		sampleUrl: samplePage(),
	};
}

const notFound = () => new ApiError({ kind: "not_found", status: 404, code: "NOT_FOUND" });

export async function answerMessages(request: DemoRequest): Promise<unknown> {
	const { method = "GET", body, query, state, nowMs } = request;
	const memory = memoryOf(request.store.id);
	const [, , action, ...key] = request.rest.split("/");
	switch (action) {
		case undefined: {
			if (!query?.reservationId) return listOf(request, state);
			const id = String(query.reservationId);
			const day = await demoServer(request.store.id).dayOf(id);
			return day ? listOf(request, day, id) : ({ items: [], nextCursor: null } satisfies MessageList);
		}
		case "send":
			return send(request, body as SendMessageInput);
		case "test": {
			const { to } = body as TestMessageInput;
			return { to: to ?? "staff@example.com", isPractice: true } satisfies TestMessageResult;
		}
		case "settings":
			Object.assign(memory.settings, body as MessageSettingsInput);
			return settingsOf(request);
		case "templates": {
			if (key.length === 0) return settingsOf(request);
			const [kind, channel, language] = key as [TemplateKey["kind"], TemplateKey["channel"], TemplateKey["language"]];
			memory.templates = memory.templates.filter(
				(one) => one.kind !== kind || one.channel !== channel || one.language !== language,
			);
			if (method === "PUT") {
				memory.templates.push({ kind, channel, language, ...(body as SaveTemplateInput), updatedMs: nowMs });
			}
			return settingsOf(request);
		}
		default:
			throw notFound();
	}
}

/** 予約の一覧のうち、来店前の確認に回答が無い予約だけに答える */
export async function answerUnanswered(request: DemoRequest) {
	const { from, guestConfirmation } = request.query ?? {};
	if (request.rest !== "/reservations" || guestConfirmation !== "unanswered") throw notFound();
	const state = await demoServer(request.store.id).openDay(String(from));
	const reminded = new Set(
		recordsOf(request, state)
			.filter((record) => record.kind === "reminder")
			.map((record) => record.reservation?.id),
	);
	const items = Object.values(state.reservations)
		.filter((row) => row.status === "confirmed" && row.guestConfirmedMs === null && reminded.has(row.id))
		.map(({ id }) => ({ id }));
	return { items, nextCursor: null };
}
