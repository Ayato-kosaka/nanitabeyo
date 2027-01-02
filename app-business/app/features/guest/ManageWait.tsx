import type { GuestCreateResult, GuestWait } from "@shared/contracts/guestBooking";
import { remainingUntil } from "@shared/domain/guestBooking";
import { useState } from "react";
import { useNavigate } from "react-router";
import { useT } from "../../lib/i18n";
import { Button, Dialog, Facts, LinkButton, Notice } from "../../ui";
import { guestProblem, useGuestApi, waitPathOf } from "./api";
import { useGuestFormat, useGuestT } from "./format";
import { CallLink } from "./GuestStates";
import { useNow } from "./HoldBar";
import { manageMessages } from "./manageMessages";

/** キャンセル待ちの確認。空いたら、このページで 1 回押せば予約になる */
export function ManageWait({ token, wait, onChanged }: { token: string; wait: GuestWait; onChanged: () => void }) {
	const t = useT(manageMessages);
	const common = useGuestT();
	const format = useGuestFormat();
	const call = useGuestApi();
	const navigate = useNavigate();
	const now = useNow(wait.offer !== null);
	const [id] = useState(() => crypto.randomUUID());
	const [isBusy, setIsBusy] = useState(false);
	const [isLeaving, setIsLeaving] = useState(false);
	const [problem, setProblem] = useState<unknown>(null);

	const offer = wait.offer && !remainingUntil(wait.offer.expiresMs, now).isOver ? wait.offer : null;
	const status = wait.status === "notified" && !offer ? "waiting" : wait.status;
	const run = async (work: () => Promise<void>) => {
		setIsBusy(true);
		setProblem(null);
		try {
			await work();
		} catch (error) {
			setProblem(error);
			onChanged();
		} finally {
			setIsBusy(false);
		}
	};
	const accept = () =>
		run(async () => {
			const result = await call<GuestCreateResult>(waitPathOf(token, "/accept"), {
				method: "POST",
				body: { id, startMs: offer!.startMs },
			});
			const next = `/m/${encodeURIComponent(result.token)}`;
			if (result.payment) void navigate(`/pay/${encodeURIComponent(result.payment.payToken)}?next=${next}`);
			else void navigate(next, { replace: true, state: { isNew: true } });
		});
	const leave = () =>
		run(async () => {
			await call(waitPathOf(token, "/leave"), { method: "POST" });
			setIsLeaving(false);
			onChanged();
		});

	const heading = {
		waiting: ["waiting", wait.hasEmail ? "waitingBody" : "waitingBodyNoEmail"],
		notified: ["waitOffer", null],
		booked: ["waitBooked", null],
		closed: ["waitClosed", "waitClosedBody"],
	} as const;
	const [title, body] = heading[status];
	const rangeOf = () => {
		if (wait.fromMs === null || wait.toMs === null) return null;
		const [from, to] = [wait.fromMs, wait.toMs].map((ms) => format.clock(format.split(ms, wait.timeZone).minute));
		return from === to ? from : `${from} – ${to}`;
	};
	const range = rangeOf();
	return (
		<div className="flex flex-col gap-7 pt-6 pb-16">
			<div className="flex flex-col gap-1">
				<p className="font-semibold text-ink-2">{wait.storeName}</p>
				<h1 className="text-title leading-title font-bold">{t(title)}</h1>
				{body && <p className="text-ink-2">{t(body)}</p>}
			</div>
			{offer && (
				<div className="flex flex-col gap-3">
					<p role="timer">
						{t("waitOfferBody", {
							time: format.dateTime(offer.startMs, wait.timeZone),
							left: format.left(offer.expiresMs, now),
						})}
					</p>
					<Button variant="primary" size="l" isFullWidth isBusy={isBusy} onClick={() => void accept()}>
						{t("waitAccept")}
					</Button>
				</div>
			)}
			{problem !== null && (
				<div role="alert">
					<Notice tone="danger">
						<p>{common(guestProblem(problem))}</p>
					</Notice>
				</div>
			)}
			{status === "booked" && wait.reservationToken && (
				<LinkButton variant="primary" size="l" isFullWidth to={`/m/${encodeURIComponent(wait.reservationToken)}`}>
					{t("waitOpenBooking")}
				</LinkButton>
			)}
			<Facts
				items={[
					{ label: common("date"), value: format.date(wait.date) },
					...(range ? [{ label: t("waitRange"), value: range }] : []),
					{ label: t("party"), value: format.people(wait.partySize) },
				]}
			/>
			<div className="flex flex-col gap-2">
				{(status === "waiting" || status === "closed") && wait.storeKey && (
					<LinkButton
						size="l"
						isFullWidth
						variant={status === "closed" ? "primary" : "secondary"}
						to={`/r/${encodeURIComponent(wait.storeKey)}`}>
						{t("waitSeeOthers")}
					</LinkButton>
				)}
				{wait.storePhone && status !== "booked" && <CallLink phone={wait.storePhone} />}
				{(status === "waiting" || status === "notified") && (
					<Button variant="quiet" size="l" className="text-danger!" onClick={() => setIsLeaving(true)}>
						{t("waitLeave")}
					</Button>
				)}
			</div>
			<Dialog
				isOpen={isLeaving}
				onClose={() => setIsLeaving(false)}
				title={t("waitLeaveTitle")}
				footer={
					<>
						<Button onClick={() => setIsLeaving(false)}>{common("back")}</Button>
						<Button variant="danger" isBusy={isBusy} onClick={() => void leave()}>
							{t("waitLeave")}
						</Button>
					</>
				}>
				<p>{t("waitLeaveBody")}</p>
			</Dialog>
		</div>
	);
}
