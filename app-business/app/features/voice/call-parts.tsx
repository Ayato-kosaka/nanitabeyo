import type { VoiceCall, VoiceCallSummary, VoiceTurnView } from "@shared/contracts/voice";
import { ArrowRight } from "lucide-react";
import { useEffect, useRef } from "react";
import { Link } from "react-router";
import { cx } from "../../lib/cx";
import { useT } from "../../lib/i18n";
import { useStore } from "../../lib/store";
import { Badge, type BadgeTone } from "../../ui";
import { messageKindMessages, outcomeMessages, voiceMessages } from "./messages";

const TONES: Partial<Record<NonNullable<VoiceCallSummary["outcome"]>, BadgeTone>> = {
	booked: "ok",
	changed: "ok",
	cancelled: "ok",
	requested: "warn",
	message: "warn",
	error: "danger",
};

export function OutcomeBadge({ call }: { call: VoiceCallSummary }) {
	const t = useT(voiceMessages);
	const outcome = useT(outcomeMessages);
	if (call.outcome === null) return <Badge>{t("talking")}</Badge>;
	return <Badge tone={TONES[call.outcome]}>{outcome(call.outcome)}</Badge>;
}

/** 会話。AI は左、客は右。新しい発言が見える位置まで自動で送る */
export function Transcript({
	turns,
	pendingText = "",
	isLive = false,
	className,
}: {
	turns: readonly VoiceTurnView[];
	pendingText?: string;
	isLive?: boolean;
	className?: string;
}) {
	const t = useT(voiceMessages);
	const listRef = useRef<HTMLOListElement>(null);
	useEffect(() => {
		// scrollIntoView は使わない（外側の画面まで一緒に動く）
		if (isLive && listRef.current) listRef.current.scrollTop = listRef.current.scrollHeight;
	}, [isLive, turns.length, pendingText]);
	return (
		<ol
			ref={listRef}
			aria-label={t("transcript")}
			aria-live={isLive ? "polite" : undefined}
			// 会話が長くなると中だけが動く。キーボードでも読み返せるように
			tabIndex={isLive ? 0 : undefined}
			className={cx("flex flex-col gap-3", className)}>
			{turns.map((turn, index) => (
				<Bubble
					key={turn.seq}
					isCaller={turn.speaker === "caller"}
					isContinued={turns[index - 1]?.speaker === turn.speaker}
					isInterrupted={turn.isInterrupted}>
					{turn.text}
				</Bubble>
			))}
			{pendingText && (
				<Bubble isCaller isPending>
					{pendingText}
				</Bubble>
			)}
		</ol>
	);
}

function Bubble({
	isCaller,
	isContinued,
	isInterrupted,
	isPending,
	children,
}: {
	isCaller: boolean;
	/** 同じ人が続けて話した。名前は最初の 1 つにだけ出す（読み上げには残す） */
	isContinued?: boolean;
	isInterrupted?: boolean;
	isPending?: boolean;
	children: string;
}) {
	const t = useT(voiceMessages);
	return (
		<li className={cx("flex max-w-[88%] flex-col gap-1", isCaller ? "items-end self-end" : "items-start self-start")}>
			<span className={cx("text-sub text-ink-3", isContinued && !isInterrupted && "sr-only")}>
				{t(isCaller ? "customer" : "ai")}
				{isInterrupted && `（${t("interrupted")}）`}
			</span>
			<p
				className={cx(
					"rounded-m px-3 py-2 text-body wrap-anywhere",
					isCaller ? "bg-surface-3 text-ink" : "border border-line-strong bg-surface text-ink",
					isPending && "text-ink-3",
				)}>
				{children}
			</p>
		</li>
	);
}

/** この通話で台帳に入ったもの・店に残した伝言 */
export function CallResults({ call }: { call: VoiceCall }) {
	const t = useT(voiceMessages);
	const kind = useT(messageKindMessages);
	const { store } = useStore();
	const done = {
		create: ["doneCreate", "doneCreateRequest"],
		change: ["doneChange", "doneChangeRequest"],
		cancel: ["doneCancel", "doneCancelRequest"],
	} as const;
	if (call.written.length + call.messages.length === 0) return null;
	return (
		<ul className="divide-y divide-line border-y border-line">
			{call.written.map((item, index) => (
				<li
					key={`${item.reservationId}-${index}`}
					className="flex flex-wrap items-center justify-between gap-x-3 gap-y-1 py-2.5">
					<span className="text-body font-semibold">{t(done[item.kind][item.isRequest ? 1 : 0])}</span>
					<Link
						to={`/app/${store.id}/reservations/${item.reservationId}?date=${item.serviceDate}`}
						className="inline-flex min-h-tap items-center gap-1 text-body font-semibold underline underline-offset-4">
						{t("openReservation", { code: item.code })}
						<ArrowRight aria-hidden className="size-4" />
					</Link>
				</li>
			))}
			{call.messages.map((message, index) => (
				<li key={index} className="flex flex-col gap-1 py-2.5">
					<span className="flex items-center gap-2 text-body font-semibold">
						{kind(message.kind)}
						{message.isUrgent && <Badge tone="danger">{t("urgent")}</Badge>}
					</span>
					<p className="text-body whitespace-pre-wrap text-ink-2 wrap-anywhere">{message.body}</p>
				</li>
			))}
		</ul>
	);
}
