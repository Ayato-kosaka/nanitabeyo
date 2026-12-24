import type { GuestPayPage } from "@shared/contracts/payments";
import { useEffect, useRef, useState } from "react";
import { Navigate, useSearchParams } from "react-router";
import { useT } from "../../../lib/i18n";
import { Button, LinkButton, Skeleton } from "../../../ui";
import { CallLink } from "../../guest/GuestStates";
import { useMoney } from "../money";
import { payMessages } from "./messages";
import { PayForm } from "./PayForm";
import { SLOW_AFTER_MS, type Pay } from "./usePay";

/** 支払いのあとに戻る所。よそのサイトへ飛ばされないよう、予約の確認の画面だけを許す */
export const nextOf = (raw: string | null) => (raw && /^\/m\/[\w-]+$/.test(raw) ? raw : null);

export function PayFlow({ pay, data }: { pay: Pay; data: GuestPayPage }) {
	const [params] = useSearchParams();
	const next = nextOf(params.get("next"));
	const { state, purpose } = data;
	// 開いたときにもう済んでいたのか、この画面で済ませたのか。«予約が決まりました» と出すのは後の方だけ
	const wasUnsettled = useRef(state === "open" || state === "processing");
	useEffect(() => {
		if (state === "open" || state === "processing") wasUnsettled.current = true;
	}, [state]);

	if (state === "open") return <PayForm pay={pay} data={data} />;
	if (state === "processing") return <Processing pay={pay} />;
	if (state === "done" && purpose !== "fee" && next) {
		return <Navigate replace to={next} state={{ isNew: purpose === "booking" && wasUnsettled.current }} />;
	}
	return <Settled data={data} next={next} />;
}

function Processing({ pay }: { pay: Pay }) {
	const t = useT(payMessages);
	const [isLong, setIsLong] = useState(false);
	useEffect(() => {
		const timer = setTimeout(() => setIsLong(true), SLOW_AFTER_MS);
		return () => clearTimeout(timer);
	}, []);
	return (
		<div role="status" className="flex flex-col items-start gap-3 pt-10 pb-16">
			<h1 className="text-title leading-title font-bold">{t("processingTitle")}</h1>
			<p className="text-ink-2">{t(isLong ? "processingLong" : "processingBody")}</p>
			{isLong ? (
				<Button size="l" className="mt-2" isBusy={pay.page.isFetching} onClick={() => void pay.page.refetch()}>
					{t("reload")}
				</Button>
			) : (
				<Skeleton className="h-2 w-full" />
			)}
		</div>
	);
}

/** これ以上することが無い画面。どうなったかと、次の行き先を 1 つだけ出す */
function Settled({ data, next }: { data: GuestPayPage; next: string | null }) {
	const t = useT(payMessages);
	const money = useMoney(data.currency);
	const { state, purpose, store } = data;
	const isRequest = purpose === "booking" && data.reservation.status === "requested";
	const text = (() => {
		if (state === "closed") return { title: t("closedTitle"), body: t("closedBody") };
		if (state === "expired") {
			return purpose === "booking"
				? { title: t("expiredTitle"), body: t("expiredBody") }
				: { title: t("expiredLinkTitle"), body: t("expiredLinkBody") };
		}
		if (purpose === "fee") {
			return { title: t("doneFee"), body: t("doneFeeBody", { amount: money(data.dueNowMinor) }) };
		}
		if (purpose === "card") return { title: t("doneCard"), body: null };
		return isRequest
			? { title: t("doneRequest"), body: t("doneRequestBody") }
			: { title: t("doneBooking"), body: null };
	})();
	const canCall = state !== "done" && store.phone !== null;
	return (
		<div className="flex flex-col items-start gap-3 pt-6 pb-16">
			<p className="font-semibold break-words text-ink-2">{store.name}</p>
			<h1 className="text-title leading-title font-bold">{text.title}</h1>
			{text.body && <p className="text-ink-2">{text.body}</p>}
			<div className="mt-2 flex w-full flex-col gap-3">
				{next && (
					<LinkButton size="l" isFullWidth to={next} replace>
						{t(state === "expired" ? "backToBooking" : "seeBooking")}
					</LinkButton>
				)}
				{canCall && <CallLink phone={store.phone!} />}
			</div>
		</div>
	);
}
