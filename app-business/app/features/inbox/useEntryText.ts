import type { InboxEntry } from "@shared/contracts/inbox";
import type { MessageError } from "@shared/contracts/messaging";
import type { MessageKind } from "@shared/domain/messaging";
import { formatMoney } from "@shared/domain/paymentPolicy";
import { toServiceTime } from "@shared/domain/serviceDate";
import { useCallback } from "react";
import { useLocale, useT } from "../../lib/i18n";
import { useStore } from "../../lib/store";
import { formatDate, formatDateShort, formatTime, joinDateTime } from "../../lib/time";
import { reasonMessages } from "../../offline/reasonText";
import { sourceMessages, useGuestLabel } from "../ledger";
import { messageErrorMessages, messageKindMessages } from "../messaging/messages";
import { codeMessages, fieldMessages } from "./messages";
import { clashOf, isInHouse } from "./sections";

const has = <T extends object>(names: T, key: unknown): key is keyof T => typeof key === "string" && key in names;

export type EntrySource = Pick<InboxEntry, "kind" | "payload" | "reservation" | "others">;
/** «何が起きていて、何をすればよいか» の 1 文。新しい予約のように見れば分かるものは null。count は対象の組数（分かるときだけ） */
export function useEntryText(): (entry: EntrySource, count?: number) => string | null {
	const t = useT(codeMessages);
	const field = useT(fieldMessages);
	const reason = useT(reasonMessages);
	const messageKind = useT(messageKindMessages);
	const source = useT(sourceMessages);
	const guestLabel = useGuestLabel();
	const locale = useLocale();
	const { store } = useStore();
	return useCallback(
		({ kind, payload, reservation, others }, count) => {
			const { code } = payload;
			const clock = (ms: number) => formatTime(ms, store.timeZone, store.dayEndHour);
			// 項目を受信したあとに日時や人数が変わっていることがある。読めていれば、いまの予約の値を使う
			const startMs = reservation?.startMs ?? payload.startMs;
			const party = reservation?.partySize ?? Number(payload.partySize ?? 0);
			const time = typeof startMs === "number" ? clock(startMs) : "";
			const [other] = others;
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
					if (count) return t("ready_to_freeze_of", { n: count });
					return t("ready_to_freeze", {
						date: typeof payload.serviceDate === "string" ? formatDate(payload.serviceDate, locale) : "",
					});
				case "unassigned": {
					if (!time || !party) return t("unassigned");
					const isFull = !has(reasonMessages.ja, payload.reason) || payload.reason === "full";
					return isFull ? t("unassigned_at", { time, n: party }) : reason(payload.reason as "full", { party, time });
				}
				case "overlapped": {
					const clash = clashOf({ reservation, others });
					if (!clash || !reservation) return t("overlapped");
					const key = !isInHouse(clash.other)
						? "overlapped_with"
						: isInHouse(reservation)
							? "overlapped_seated"
							: "overlapped_in_use";
					return t(key, {
						table: clash.table,
						time: clock(clash.other.startMs),
						name: guestLabel(clash.other),
						guest: guestLabel(reservation),
					});
				}
				case "same_phone":
					return other
						? t("same_phone_as", {
								when: joinDateTime(formatDateShort(other.serviceDate, locale), clock(other.startMs)),
								n: other.partySize,
								source: other.sourceMedia ?? source(other.source),
							})
						: t("same_phone");
				case "fee_decision":
					return typeof payload.amountMinor === "number"
						? t("fee_decision_of", {
								amount: formatMoney(payload.amountMinor, String(payload.currency ?? "JPY"), locale),
							})
						: t("fee_decision");
				case "seat_opened":
					return t("seat_opened", { time });
				case "call_guest":
				case "check_contact":
					return t(code === "call_guest" && payload.reason === "no_contact" ? "call_guest_no_contact" : code, {
						what: has(messageKindMessages.ja, payload.messageKind)
							? messageKind(payload.messageKind as MessageKind)
							: "",
					});
				case "channel_rejected":
					return t(payload.isCancelled ? "channel_rejected_cancel" : "channel_rejected", {
						media: typeof payload.media === "string" ? payload.media : t("aMedia"),
						reason: has(reasonMessages.ja, payload.reason)
							? reason(payload.reason, { party, time })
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
		[t, field, reason, messageKind, source, guestLabel, locale, store.timeZone, store.dayEndHour],
	);
}

/** 主文に続ける補足。通知が届かなかった理由と、グルメサイトの管理画面で予約を探すための番号 */
export function useEntryNote(): (entry: Pick<InboxEntry, "payload">) => string | null {
	const t = useT(codeMessages);
	const messageError = useT(messageErrorMessages);
	return useCallback(
		({ payload }) => {
			if (payload.code === "call_guest" || payload.code === "check_contact") {
				if (payload.reason === "no_contact") return t("no_email");
				return has(messageErrorMessages.ja, payload.reason)
					? t("delivery_reason", { reason: messageError(payload.reason as MessageError) })
					: null;
			}
			return typeof payload.externalId === "string"
				? t("channel_external", {
						media: typeof payload.media === "string" ? payload.media : t("aMedia"),
						id: payload.externalId,
					})
				: null;
		},
		[t, messageError],
	);
}
