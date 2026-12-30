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
/** メールが届いていない結果 */
export const NOT_DELIVERED: readonly MessageStatus[] = ["bounced", "failed", "skipped"];
type Result = Pick<MessageSummary, "status"> & Partial<Pick<MessageSummary, "isToldInApp">>;
/** メールが届いておらず、店舗の対応が必要な通知。アプリ内通知で知らせた «未送信» は含まない（API の絞り込みと同じ） */
export const isNotDelivered = ({ status, isToldInApp }: Result) =>
	NOT_DELIVERED.includes(status) && !(isToldInApp && status === "skipped");
/** メールアドレスの登録が無く、アプリ内通知だけで知らせた。メールの宛先と結果は表示しない */
export const isAppOnly = ({ error, isToldInApp }: Pick<MessageSummary, "error" | "isToldInApp">) =>
	isToldInApp && error === "no_contact";

/** 宛先の種類の名前。電話番号宛ては、過去の送信の記録だけにある */
export const channelKeyOf = ({ channel }: Pick<MessageSummary, "channel">) => (channel === "email" ? "email" : "phone");

/** 通知の結果と、送信できなかった理由 */
export function MessageResult({ message }: { message: Pick<MessageSummary, "status" | "error" | "isToldInApp"> }) {
	const status = useT(messageStatusMessages);
	const error = useT(messageErrorMessages);
	return (
		<span className="flex flex-wrap items-center gap-x-2 gap-y-1">
			{!isAppOnly(message) && (
				<>
					<Badge tone={TONE[message.status]}>{status(message.status)}</Badge>
					{message.error && <span className="text-note text-ink-3">{error(message.error)}</span>}
				</>
			)}
			{message.isToldInApp && <Badge tone="ok">{status("toldInApp")}</Badge>}
		</span>
	);
}
