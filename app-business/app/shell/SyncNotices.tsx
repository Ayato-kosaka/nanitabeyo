import { Phone } from "lucide-react";
import { useEffect, useState } from "react";
import { useNavigate } from "react-router";
import { useExternalStore } from "../lib/externalStore";
import { useLocale, useT } from "../lib/i18n";
import { formatPhone } from "../lib/phone";
import { useStore } from "../lib/store";
import { formatDateShort, formatTime } from "../lib/time";
import { useLedger, useReasonText, useSubmit, type QueueItem } from "../offline";
import { useCommandText } from "../offline/commandText";
import { Button, Dialog, dismissToast, showToast } from "../ui";
import { shellMessages } from "./messages";

/** 送った結果のうち、人が知っておくことだけを出す。うまくいった 1 件ごとには出さない */
export function SyncNotices() {
	const t = useT(shellMessages);
	const ledger = useLedger();
	const { store } = useStore();
	const navigate = useNavigate();
	const rejected = useExternalStore(ledger.rejected);
	const [isOpen, setIsOpen] = useState(false);
	const openList = () => {
		// 件数の通知は、一覧を開いた後は不要になる
		dismissToast();
		setIsOpen(true);
	};
	useEffect(() => {
		const stop = ledger.onNotice((notice) => {
			if (notice.kind === "sent") showToast({ message: t("sentAfterReconnect", { n: notice.count }) });
			else if (notice.kind === "conflict") {
				showToast({
					message: t("conflict", { n: notice.outcomes.length }),
					tone: "failed",
					action: { label: t("openInbox"), onPress: () => void navigate(`/app/${store.id}/inbox`) },
				});
			} else {
				showToast({
					message: t("rejected", { n: notice.count }),
					tone: "failed",
					// 画面の上部の帯が同じ内容を示し続けるため、通知は残さない
					durationMs: 8_000,
					action: { label: t("showRejected"), onPress: () => setIsOpen(true) },
				});
			}
		});
		return () => void stop();
	}, [ledger, navigate, store.id, t]);
	return (
		<>
			{rejected.length > 0 && (
				<div className="no-print flex min-h-10 items-center gap-3 border-b border-danger bg-danger-tint px-gutter text-note font-semibold text-danger">
					<p className="flex-1">{t("rejected", { n: rejected.length })}</p>
					<button type="button" onClick={openList} className="min-h-tap px-2.5 font-bold underline underline-offset-4">
						{t("showRejected")}
					</button>
				</div>
			)}
			<Dialog isOpen={isOpen && rejected.length > 0} onClose={() => setIsOpen(false)} title={t("rejectedTitle")}>
				<p className="text-body text-ink-2">{t("rejectedBody")}</p>
				<ul className="divide-y divide-line border-y border-line">
					{rejected.map((item) => (
						<RejectedRow key={item.mutationId} item={item} onLeave={() => setIsOpen(false)} />
					))}
				</ul>
			</Dialog>
		</>
	);
}

function RejectedRow({ item, onLeave }: { item: QueueItem; onLeave: () => void }) {
	const t = useT(shellMessages);
	const navigate = useNavigate();
	const ledger = useLedger();
	const submit = useSubmit();
	const { store, can } = useStore();
	const locale = useLocale();
	const reasonText = useReasonText();
	const commandText = useCommandText();
	const { state } = ledger.read(item.serviceDate);
	// 登録できなかった予約は台帳に無い。お客様へ連絡して登録し直せるように、来店日時と電話番号をここに出す
	const booking = item.command.type === "reservation.create" ? item.command : null;
	// 満席・席の移動の確認など、台帳の規則で断られた予約は、同じ内容を送り直しても断られる。入力した内容を引き継いで
	// 登録画面を開き、いまの空席を見て登録し直してもらう
	const isRetried = booking !== null && !!item.outcome?.reason;
	const phone = can("guest:read_contact") ? booking?.details?.guestPhoneE164 : null;
	return (
		<li className="flex flex-col gap-2 py-3">
			<div>
				<p className="text-body font-semibold">{commandText(item.command, state)}</p>
				{booking && (
					<p>
						{t("rejectedFor", {
							when: `${formatDateShort(item.serviceDate, locale)} ${formatTime(booking.startMs, store.timeZone, store.dayEndHour)}`,
						})}
					</p>
				)}
				<p className="text-note text-ink-3">
					{formatDateShort(item.serviceDate, locale)} {formatTime(item.occurredMs, store.timeZone, store.dayEndHour)}{" "}
					{item.actor.name}
				</p>
				{item.outcome?.reason && (
					<p className="text-note font-semibold text-danger">{reasonText(item.outcome.reason, state)}</p>
				)}
			</div>
			<div className="flex flex-wrap gap-2">
				{isRetried ? (
					<Button
						onClick={() => {
							onLeave();
							void navigate(`/app/${store.id}/reservations/new?date=${item.serviceDate}&retry=${item.mutationId}`);
						}}>
						{t("retryBooking")}
					</Button>
				) : (
					<Button
						onClick={async () => {
							// 前の答えはサーバーに残っているので、同じ鍵では送れない。新しい操作として出し直す
							const result = await submit(item.command, item.serviceDate);
							if (!result) return;
							if (result.ok) void ledger.dismissRejected(item.mutationId);
							showToast(
								result.ok ? { message: t("resent") } : { message: reasonText(result.reason, state), tone: "failed" },
							);
						}}>
						{t("resend")}
					</Button>
				)}
				<Button variant="quiet" onClick={() => void ledger.dismissRejected(item.mutationId)}>
					{t("dismiss")}
				</Button>
				{phone && (
					<a
						href={`tel:${phone}`}
						className="inline-flex min-h-tap items-center gap-2 px-2 font-semibold underline underline-offset-4">
						<Phone aria-hidden className="size-4" />
						{t("callGuest", { phone: formatPhone(phone) })}
					</a>
				)}
			</div>
		</li>
	);
}
