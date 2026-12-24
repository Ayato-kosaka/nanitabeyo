import type { InboxEntry } from "@shared/contracts/inbox";
import type { MessageError } from "@shared/contracts/messaging";
import type { MessageKind } from "@shared/domain/messaging";
import { toServiceTime } from "@shared/domain/serviceDate";
import { useCallback } from "react";
import { useLocale, useT } from "../../lib/i18n";
import { useStore } from "../../lib/store";
import { formatDate, formatTime } from "../../lib/time";
import { reasonMessages } from "../../offline/reasonText";
import { messageErrorMessages, messageKindMessages } from "../messaging/messages";
import { codeMessages, fieldMessages } from "./messages";

const has = <T extends object>(names: T, key: unknown): key is keyof T => typeof key === "string" && key in names;

/** «何が起きていて、何をすればよいか» の 1 文。新しい予約のように見れば分かるものは null */
export function useEntryText(): (entry: InboxEntry) => string | null {
	const t = useT(codeMessages);
	const field = useT(fieldMessages);
	const reason = useT(reasonMessages);
	const messageKind = useT(messageKindMessages);
	const messageError = useT(messageErrorMessages);
	const locale = useLocale();
	const { store } = useStore();
	return useCallback(
		({ kind, payload }) => {
			const { code } = payload;
			const time =
				typeof payload.startMs === "number" ? formatTime(payload.startMs, store.timeZone, store.dayEndHour) : "";
			switch (code) {
				case "booked":
				case "needs_reply":
					return null;
				case "changed": {
					const names = (Array.isArray(payload.fields) ? payload.fields : []).filter((name) =>
						has(fieldMessages.ja, name),
					) as (keyof (typeof fieldMessages)["ja"])[];
					return names.length > 0
						? t("changed", { fields: [...new Set(names.map((name) => field(name)))].join("・") })
						: t("changedSome");
				}
				case "cancelled":
					return t(
						payload.by === "media"
							? "cancelledByMedia"
							: payload.by === "system"
								? "cancelledBySystem"
								: "cancelledByGuest",
					);
				case "ready_to_freeze":
					return t("ready_to_freeze", {
						date: typeof payload.serviceDate === "string" ? formatDate(payload.serviceDate, locale) : "",
					});
				case "seat_opened":
					return t("seat_opened", { time });
				case "call_guest":
					return t("call_guest", {
						what: has(messageKindMessages.ja, payload.messageKind)
							? messageKind(payload.messageKind as MessageKind)
							: "",
						reason: messageError(
							has(messageErrorMessages.ja, payload.reason) ? (payload.reason as MessageError) : "provider_down",
						),
					});
				case "channel_rejected":
					return t(payload.isCancelled ? "channel_rejected_cancel" : "channel_rejected", {
						media: typeof payload.media === "string" ? payload.media : t("aMedia"),
						reason: has(reasonMessages.ja, payload.reason)
							? reason(payload.reason, { party: Number(payload.partySize ?? 0), time })
							: reason("invalid_input"),
					});
				case "channel_mismatch":
					return t("channel_mismatch", { n: Number(payload.mismatchCount ?? 0) });
				case "guest_erase_requested":
					return t("guest_erase_requested", {
						due:
							typeof payload.dueMs === "number"
								? formatDate(
										toServiceTime(new Date(payload.dueMs), store.timeZone, store.dayEndHour).serviceDate,
										locale,
									)
								: "",
					});
				case "store_report": {
					const key = `store_report_${payload.field}`;
					return t(has(codeMessages.ja, key) ? key : "store_report");
				}
				default:
					if (has(codeMessages.ja, code)) return t(code);
					// ほかの担当が足した種類で、文がまだ無いもの
					return kind === "new" ? null : t("otherKind");
			}
		},
		[t, field, reason, messageKind, messageError, locale, store.timeZone, store.dayEndHour],
	);
}
