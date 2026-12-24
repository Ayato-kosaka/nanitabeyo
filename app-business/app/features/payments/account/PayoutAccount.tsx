import type { OnboardingLink, PaymentAccount, PaymentAccountStatus } from "@shared/contracts/payments";
import { ExternalLink } from "lucide-react";
import { useState } from "react";
import { useSearchParams } from "react-router";
import type { Organization } from "../../org/OrgPage";
import { useT } from "../../../lib/i18n";
import { Button, ChipGroup, DemoBadge, ErrorState, List, ListRow, Notice, Section, SkeletonRows } from "../../../ui";
import { usePaymentsQuery, usePaymentsSend } from "../api";
import { useMoment } from "../money";
import { accountMessages } from "./messages";
import { ScheduleSheet } from "./ScheduleSheet";
import { StoresSheet } from "./StoresSheet";

export const accountPath = (organizationId: string, rest = "") =>
	`/v1/business/organizations/${encodeURIComponent(organizationId)}/payment-account${rest}`;
/** 決済会社の画面。口座の持ち主が、自分のログインで開く */
const PROVIDER_DASHBOARD = "https://dashboard.stripe.com/payouts";
const MOCK_STATES = ["pending", "in_review", "active", "restricted", "disconnected"] as const;
/** 開く前に手元に用意してもらうもの */
const NEEDS = ["business", "representative", "identity_document", "bank_account"] as const;
/** 審査の途中と、戻ってきた直後だけ、押さなくても変わるようにする */
const POLL_MS = 15_000;
const isMoving = (status: PaymentAccountStatus | undefined) => status === "pending" || status === "in_review";

export function PayoutAccount({ organization }: { organization: Organization }) {
	const [params] = useSearchParams();
	const from = params.get("from");
	const account = usePaymentsQuery<PaymentAccount>(accountPath(organization.id), {
		refetchMs: (data) => from !== null && isMoving(data?.status) && POLL_MS,
	});
	if (!account.data) {
		return account.isError ? (
			<ErrorState error={account.error} onRetry={() => void account.refetch()} />
		) : (
			<SkeletonRows />
		);
	}
	return <Account organization={organization} account={account.data} from={from} />;
}

function Account({
	organization,
	account,
	from,
}: {
	organization: Organization;
	account: PaymentAccount;
	from: string | null;
}) {
	const t = useT(accountMessages);
	const { status, missing, isMock } = account;
	const canWrite = organization.can("payout_account:write");
	const { send, isBusy } = usePaymentsSend();
	const [error, setError] = useState<string | null>(null);
	const [opened, setOpened] = useState<"schedule" | "stores" | null>(null);
	const moment = useMoment(organization.stores[0] ?? { timeZone: "Asia/Tokyo", dayEndHour: 29 });

	const open = async () => {
		setError(null);
		const result = await send<OnboardingLink>("POST", accountPath(organization.id, "/onboarding-link"), {});
		if (result.ok) location.assign(result.data.url);
		else setError(result.error);
	};
	const setMock = async (next: (typeof MOCK_STATES)[number]) => {
		setError(null);
		const result = await send("POST", accountPath(organization.id, "/mock-state"), { status: next });
		if (!result.ok) setError(result.error);
	};
	const action = { none: "openNew", pending: "openMore", restricted: "openFix", disconnected: "openAgain" } as const;
	const actionKey = status in action ? action[status as keyof typeof action] : null;
	const items = status === "none" ? NEEDS : missing;
	const linked = account.stores.filter((store) => store.isLinked);
	const isOpened = status !== "none" && status !== "disconnected";
	const isStopped = status === "restricted" || status === "disconnected";
	return (
		<>
			{from === "expired" && (
				<div className="pb-5">
					<Notice tone="warn">{t("fromExpired")}</Notice>
				</div>
			)}
			{from === "done" && isMoving(status) && (
				<div className="pb-5">
					<Notice>{t("fromDone")}</Notice>
				</div>
			)}
			{error && (
				<div role="alert" className="pb-5">
					<Notice tone="danger">{error}</Notice>
				</div>
			)}
			<Section>
				<div className="flex flex-col items-start gap-4">
					<div className="flex flex-col gap-1.5">
						<div className="flex flex-wrap items-center gap-2.5">
							<h2 className={isStopped ? "text-title font-bold text-danger" : "text-title font-bold"}>
								{t(`status_${status}`)}
							</h2>
							{isMock && <DemoBadge />}
						</div>
						<p className="max-w-[60ch] text-body text-ink-2">{t(`body_${status}`)}</p>
					</div>
					{/* 停止したあとは見出しで伝えている。「入力しないと停止します」と重ねない */}
					{account.dueMs !== null && missing.length > 0 && !isStopped && (
						<Notice tone="warn">{t("due", { at: moment.at(account.dueMs) })}</Notice>
					)}
					{items.length > 0 && (
						<div>
							<p className="text-body font-semibold">{t(status === "none" ? "needsHeading" : "missingHeading")}</p>
							<ul className="list-disc pt-1 pl-5 text-body text-ink-2">
								{items.map((item) => (
									<li key={item}>{t(`need_${item}`)}</li>
								))}
							</ul>
						</div>
					)}
					{actionKey &&
						(canWrite ? (
							<Button
								variant="primary"
								size="l"
								isBusy={isBusy}
								icon={<ExternalLink aria-hidden className="size-5" />}
								onClick={() => void open()}>
								{t(actionKey)}
							</Button>
						) : (
							<p className="text-note text-ink-3">{t("ownerOnly")}</p>
						))}
				</div>
			</Section>
			{/* 上で「オーナーのみ」の案内を出しているときは、繰り返さない */}
			{isOpened && (
				<Section title={t("settings")} description={canWrite || actionKey ? undefined : t("ownerOnly")}>
					{!account.canPayout && status === "active" && <Notice tone="warn">{t("blocked")}</Notice>}
					{account.payoutSchedule === null && status === "active" && (
						<Notice tone="warn">
							{t("scheduleNeeded")}
							{canWrite && (
								<Button className="mt-2 self-start" onClick={() => setOpened("schedule")}>
									{t("scheduleChoose")}
								</Button>
							)}
						</Notice>
					)}
					<List label={t("settings")}>
						<ListRow
							title={t("schedule")}
							description={t(`schedule_${account.payoutSchedule ?? "none"}`)}
							onClick={canWrite ? () => setOpened("schedule") : undefined}
						/>
						<ListRow
							title={t("stores")}
							description={
								linked.length === 0
									? t("storesNone")
									: linked.length === account.stores.length
										? t("storesAll", { n: linked.length })
										: t("storesSome", { n: linked.length, all: account.stores.length })
							}
							onClick={canWrite ? () => setOpened("stores") : undefined}
						/>
					</List>
					{!isMock && (
						<p className="text-note text-ink-3">
							{t("historyHint")}{" "}
							<a
								href={PROVIDER_DASHBOARD}
								target="_blank"
								rel="noreferrer"
								className="font-semibold text-ink underline underline-offset-4">
								{t("history")}
							</a>
						</p>
					)}
				</Section>
			)}
			{isMock && canWrite && status !== "none" && (
				<Section title={t("mockTitle")} description={t("mockHint")} aside={<DemoBadge />}>
					<ChipGroup
						label={t("mockSet")}
						value={status}
						onChange={(next) => void setMock(next)}
						options={MOCK_STATES.map((value) => ({ value, label: t(`mock_${value}`) }))}
					/>
				</Section>
			)}
			{opened === "schedule" && (
				<ScheduleSheet
					organizationId={organization.id}
					current={account.payoutSchedule}
					onClose={() => setOpened(null)}
				/>
			)}
			{opened === "stores" && (
				<StoresSheet organizationId={organization.id} stores={account.stores} onClose={() => setOpened(null)} />
			)}
		</>
	);
}
