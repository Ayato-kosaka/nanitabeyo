import type { CustomTemplate, MessageList, MessageRecord, MessageSettings } from "@shared/contracts/messaging";
import { defaultText, maskRecipient, messageVars, renderMessage, type MessageKind } from "@shared/domain/messaging";
import { ApiError } from "../../lib/api";
import type { DemoRequest } from "../guests/demo";

/** #2194 お試しの店の文面と記録。直した文は、この画面を開いている間だけ残る */
let templates: CustomTemplate[] = [];
let settings = { remindEnabled: true, remindHoursBefore: 24, replyToEmail: null as string | null };
const STORE = { name: "お試しの店", phone: "03-0000-0000", address: "見本市見本町 1-2-3" };

function recordsOf({ state, nowMs }: DemoRequest): MessageRecord[] {
	return Object.values(state.reservations)
		.filter((row) => row.guestPhoneE164 && row.guestName && row.createdMs <= nowMs)
		.sort((a, b) => b.createdMs - a.createdMs)
		.slice(0, 40)
		.map((row, index): MessageRecord => {
			const kind: MessageKind =
				row.status === "cancelled" ? "cancelled" : row.status === "requested" ? "requested" : "confirmed";
			const isFailed = index % 13 === 5;
			const vars = messageVars(
				{
					guestName: row.guestName,
					storeName: STORE.name,
					storePhone: STORE.phone,
					storeAddress: STORE.address,
					timeZone: state.timeZone,
					startMs: row.startMs,
					partySize: row.partySize,
					courseNames: (state.courseLines[row.id] ?? []).map((line) => line.name),
					code: row.code,
					url: `${location.origin}/m/…`,
				},
				"ja",
			);
			return {
				id: `${row.id}-message`,
				kind,
				channel: "sms",
				language: "ja",
				recipient: maskRecipient("sms", row.guestPhoneE164!),
				status: isFailed ? "failed" : "delivered",
				error: isFailed ? "address_unknown" : null,
				...renderMessage({ kind, channel: "sms", language: "ja" }, vars),
				createdMs: row.createdMs,
				sentMs: isFailed ? null : row.createdMs + 60_000,
				reservation: {
					id: row.id,
					code: row.code,
					guestName: row.guestName,
					startMs: row.startMs,
					serviceDate: row.serviceDate,
				},
			};
		});
}

export function answerMessages(request: DemoRequest): unknown {
	const { rest, method = "GET", body, query, nowMs } = request;
	const [, , what, kind, channel, language] = rest.split("/");
	if (!what) {
		const statuses = query?.status ? String(query.status).split(",") : null;
		const items = recordsOf(request).filter((row) => !statuses || statuses.includes(row.status));
		return { items, nextCursor: null } satisfies MessageList;
	}
	const answer = (): MessageSettings => ({ templates, ...settings, store: STORE, isPractice: true });
	switch (what) {
		case "templates": {
			if (method === "GET") return answer();
			const key = { kind, channel, language } as Pick<CustomTemplate, "kind" | "channel" | "language">;
			templates = templates.filter((row) => row.kind !== kind || row.channel !== channel || row.language !== language);
			if (method === "PUT") {
				const text = body as { subject: string | null; body: string };
				templates = [...templates, { ...key, ...text, updatedMs: nowMs }];
			}
			return defaultText(key.kind, key.channel, key.language);
		}
		case "settings":
			settings = { ...settings, ...(body as Partial<typeof settings>) };
			return answer();
		case "test":
			return { to: "you@example.com" };
		case "send":
			return { items: [], nextCursor: null } satisfies MessageList;
		default:
			throw new ApiError({ kind: "not_found", status: 404, code: "NOT_FOUND" });
	}
}
