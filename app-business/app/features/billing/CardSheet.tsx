import type { BillingCardSession, BillingOverview, CardSetupResult } from "@shared/contracts/billing";
import { useQueryClient } from "@tanstack/react-query";
import { lazy, Suspense, useCallback, useEffect, useMemo, useState } from "react";
import { apiFetch } from "../../lib/api";
import { useT } from "../../lib/i18n";
import { DemoBadge, ErrorState, Notice, Sheet, showToast, Skeleton } from "../../ui";
import { KEY } from "../payments/api";
import { payMessages } from "../payments/guest/messages";
import { TestCardForm } from "../payments/guest/TestCardForm";
import type { CardEntry, CardSession, PayText } from "../payments/guest/usePay";
import { billingMessages } from "./messages";
import { billingPath } from "./words";

const CardForm = lazy(() => import("../payments/guest/CardForm"));

/** 決済会社の返事を、入力欄の部品が待つ形にする */
const answerOf = ({ isSaved, problem }: CardSetupResult) => ({
	state: isSaved ? ("done" as const) : ("open" as const),
	problem:
		problem === "authentication_required"
			? ("authentication" as const)
			: problem === "no_card"
				? ("try_again" as const)
				: problem,
});

/** 利用料のカードの登録。登録できると、止まっていた請求もサーバーがその場で支払う */
export function CardSheet({ organizationId, onClose }: { organizationId: string; onClose: () => void }) {
	const t = useT(billingMessages);
	const say = useT(payMessages);
	const client = useQueryClient();
	const [session, setSession] = useState<BillingCardSession | null>(null);
	const [error, setError] = useState<unknown>(null);
	const [problem, setProblem] = useState<PayText | null>(null);

	const open = useCallback(() => {
		setError(null);
		apiFetch<BillingCardSession>(billingPath(organizationId, "/card-setup"), { method: "POST", body: {} }).then(
			setSession,
			setError,
		);
	}, [organizationId]);
	useEffect(open, [open]);

	const setupId = session?.setupId;
	const entry = useMemo((): CardEntry => {
		const send = async (path: string, body: object) => {
			const result = await apiFetch<CardSetupResult>(billingPath(organizationId, `/card-setup${path}`), {
				method: "POST",
				body: { setupId, ...body },
			});
			if (result.isSaved) {
				await client.invalidateQueries({ queryKey: [KEY] });
				const after = client.getQueryData<BillingOverview>([KEY, billingPath(organizationId), null]);
				// 登録はできたが、止まっていた請求の引き落としは断られた。成功とだけ伝えない
				if (after?.due?.problem) showToast({ tone: "failed", message: t("payFailed") });
				else showToast({ message: t("cardSaved") });
				onClose();
			}
			return answerOf(result);
		};
		return {
			sync: () => send("/finish", {}),
			enterTestCard: (card, isAuthenticationRefused) => send("/test-card", { card, isAuthenticationRefused }),
		};
	}, [client, onClose, organizationId, setupId, t]);
	const cardSession: CardSession | null = session && {
		mode: "setup",
		clientSecret: session.clientSecret,
		publishableKey: session.publishableKey,
		accountId: null,
	};
	return (
		<Sheet isOpen onClose={onClose} title={t("cardTitle")}>
			<div className="flex flex-col gap-4">
				<p className="text-body text-ink-2">{t("cardBody")}</p>
				{problem && (
					<div role="alert">
						<Notice tone="danger">
							{problem === "formFailed"
								? t("cardFormFailed")
								: problem === "problem_changed"
									? t("problem_try_again")
									: say(problem)}
						</Notice>
					</div>
				)}
				{error !== null && <ErrorState error={error} onRetry={open} />}
				{error === null && !session && <Skeleton className="h-52" />}
				{session?.isMock && (
					<>
						<div>
							<DemoBadge />
						</div>
						<TestCardForm pay={entry} submitText={t("cardSubmit")} onProblem={setProblem} />
					</>
				)}
				{cardSession && !session?.isMock && (
					<Suspense fallback={<Skeleton className="h-52" />}>
						<CardForm pay={entry} session={cardSession} submitText={t("cardSubmit")} onProblem={setProblem} />
					</Suspense>
				)}
			</div>
		</Sheet>
	);
}
