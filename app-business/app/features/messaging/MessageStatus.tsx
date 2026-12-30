import type { MessageStatus, MessageSummary } from "@shared/contracts/messaging";
import { useT } from "../../lib/i18n";
import { Badge, type BadgeTone } from "../../ui";
import { messageErrorMessages, messageStatusMessages } from "./messages";

const TONE: Record<MessageStatus, BadgeTone> = {
	queued: "neutral",
	sent: "ok",
	delivered: "ok",
	bounced: "danger",
	complained: "warn",
	failed: "danger",
	skipped: "warn",
};
/** お客様が内容を受け取っていない結果。店舗からの連絡が必要になる */
export const NOT_DELIVERED: readonly MessageStatus[] = ["bounced", "failed", "skipped"];
export const isNotDelivered = ({ status }: Pick<MessageSummary, "status">) => NOT_DELIVERED.includes(status);

/** 宛先の種類の名前。電話番号宛ては、過去の送信の記録だけにある */
export const channelKeyOf = ({ channel }: Pick<MessageSummary, "channel">) => (channel === "email" ? "email" : "phone");

/** 通知の結果と、送信できなかった理由 */
export function MessageResult({ message }: { message: Pick<MessageSummary, "status" | "error"> }) {
	const status = useT(messageStatusMessages);
	const error = useT(messageErrorMessages);
	return (
		<span className="flex flex-wrap items-center gap-x-2 gap-y-1">
			<Badge tone={TONE[message.status]}>{status(message.status)}</Badge>
			{message.error && <span className="text-note text-ink-3">{error(message.error)}</span>}
		</span>
	);
}
