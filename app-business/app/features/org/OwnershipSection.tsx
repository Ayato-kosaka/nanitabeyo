import { useState } from "react";
import type { MemberSummary } from "@shared/contracts/identity";
import type { OwnershipStatus, OwnerTransfer } from "@shared/contracts/company";
import { useT } from "../../lib/i18n";
import {
	Button,
	ConfirmDialog,
	ErrorState,
	Field,
	FormStack,
	Notice,
	RadioList,
	Section,
	Select,
	Sheet,
	showToast,
	SkeletonRows,
} from "../../ui";
import { orgPath, usePeopleQuery, useSend } from "./api";
import { companyMessages } from "./companyMessages";
import type { useWhen } from "./when";

type When = ReturnType<typeof useWhen>;

/** オーナーは会社に最低 1 人。1 人だけの会社には、いなくなる前に 2 人目を勧める */
export function OwnershipSection({
	organizationId,
	members,
	canTransfer,
	when,
}: {
	organizationId: string;
	members: readonly MemberSummary[];
	/** owner:transfer（オーナー） */
	canTransfer: boolean;
	when: When;
}) {
	const t = useT(companyMessages);
	const ownership = usePeopleQuery<OwnershipStatus>(orgPath(organizationId, "/ownership"));
	const [isOpen, setIsOpen] = useState(false);
	if (ownership.isPending) return <SkeletonRows count={1} />;
	if (!ownership.data) return <ErrorState error={ownership.error} onRetry={() => void ownership.refetch()} />;
	const { owners, transfer, payoutLockedUntil } = ownership.data;
	return (
		<Section
			title={t("ownerSection")}
			description={t("ownerSectionHint")}
			aside={canTransfer && !transfer && <Button onClick={() => setIsOpen(true)}>{t("transferOpen")}</Button>}>
			<p className="text-body">{owners.map((owner) => owner.name).join("、")}</p>
			{owners.length === 1 && !transfer && canTransfer && <Notice>{t("ownerAlone")}</Notice>}
			{payoutLockedUntil && <Notice>{t("payoutLocked", { date: when.dateTime(payoutLockedUntil) })}</Notice>}
			{isOpen && (
				<TransferSheet
					organizationId={organizationId}
					members={members.filter((member) => !member.isMe && member.status === "active")}
					onClose={() => setIsOpen(false)}
				/>
			)}
		</Section>
	);
}

/** 進行中の移譲。取り消せる期間が限られるため、メンバーの一覧より先に表示する */
export function PendingTransfer({
	organizationId,
	canCancel,
	when,
}: {
	organizationId: string;
	canCancel: boolean;
	when: When;
}) {
	const transfer = usePeopleQuery<OwnershipStatus>(orgPath(organizationId, "/ownership")).data?.transfer;
	return transfer ? (
		<div className="pb-6">
			<TransferNotice transfer={transfer} canCancel={canCancel} when={when} />
		</div>
	) : null;
}

function TransferNotice({ transfer, canCancel, when }: { transfer: OwnerTransfer; canCancel: boolean; when: When }) {
	const t = useT(companyMessages);
	const { send, isBusy } = useSend();
	const isAccepted = transfer.effectiveAt !== null;
	const names = { from: transfer.from.name, to: transfer.to.name };
	const cancel = async () => {
		const result = await send("DELETE", orgPath(transfer.organizationId, `/owner-transfers/${transfer.id}`));
		if (result.ok) showToast({ message: t("transferCancelDone") });
		else if (result.error) showToast({ message: result.error, tone: "failed" });
	};
	return (
		<Notice
			tone="warn"
			title={t(isAccepted ? "transferAccepted" : "transferRequested", names)}
			action={
				canCancel && (
					<Button isBusy={isBusy} onClick={() => void cancel()}>
						{t("transferCancel")}
					</Button>
				)
			}>
			{transfer.isByOperator && <p>{t("transferByOperator")}</p>}
			<p>
				{isAccepted
					? t("transferAcceptedBody", { date: when.dateTime(transfer.effectiveAt!) })
					: t("transferRequestedBody", { ...names, date: when.dateTime(transfer.expiresAt) })}
			</p>
		</Notice>
	);
}

type Keep = "owner" | "admin" | "none";
function TransferSheet({
	organizationId,
	members,
	onClose,
}: {
	organizationId: string;
	members: readonly MemberSummary[];
	onClose: () => void;
}) {
	const t = useT(companyMessages);
	const { send, isBusy } = useSend();
	const [toMemberId, setToMemberId] = useState<string | null>(null);
	const [keep, setKeep] = useState<Keep>("admin");
	const [hasTried, setHasTried] = useState(false);
	const [error, setError] = useState<string | null>(null);
	const submit = async () => {
		setHasTried(true);
		setError(null);
		const to = members.find((member) => member.id === toMemberId);
		if (!to) return;
		const result = await send("POST", orgPath(organizationId, "/owner-transfers"), {
			toMemberId: to.id,
			keepRole: keep === "none" ? null : keep,
		});
		if (!result.ok) return setError(result.error);
		showToast({ message: t("transferDone", { name: to.name }) });
		onClose();
	};
	return (
		<Sheet
			isOpen
			onClose={onClose}
			title={t("transferTitle")}
			footer={
				members.length > 0 && (
					<Button variant="primary" isBusy={isBusy} onClick={() => void submit()}>
						{t("transferRun")}
					</Button>
				)
			}>
			<FormStack>
				{error && (
					<div role="alert">
						<Notice tone="danger">{error}</Notice>
					</div>
				)}
				<p className="text-body">{t("transferLead")}</p>
				{members.length === 0 ? (
					<Notice>{t("transferNone")}</Notice>
				) : (
					<>
						<Field label={t("transferTo")} isRequired error={hasTried && !toMemberId ? t("needTarget") : null}>
							<Select
								value={toMemberId}
								placeholder={t("transferChoose")}
								onChange={setToMemberId}
								options={members.map((member) => ({
									value: member.id,
									label: member.email ? `${member.name}（${member.email}）` : member.name,
								}))}
							/>
						</Field>
						<div className="flex flex-col gap-1.5">
							<p className="text-body font-semibold">{t("transferKeep")}</p>
							<RadioList<Keep>
								label={t("transferKeep")}
								value={keep}
								onChange={setKeep}
								options={[
									{ value: "admin", label: t("transferKeepAdmin") },
									{ value: "owner", label: t("transferKeepOwner") },
									{ value: "none", label: t("transferKeepNone") },
								]}
							/>
						</div>
						<Notice>{t("transferPayout")}</Notice>
					</>
				)}
			</FormStack>
		</Sheet>
	);
}

/** 移譲を受ける人への申請。個人設定の先頭に出す */
export function TransferAnswers({ when }: { when: When }) {
	const t = useT(companyMessages);
	const transfers = usePeopleQuery<OwnerTransfer[]>("/v1/business/me/owner-transfers");
	const { send, isBusy } = useSend();
	const [accepting, setAccepting] = useState<OwnerTransfer | null>(null);
	const answer = async (transfer: OwnerTransfer, accept: boolean) => {
		const result = await send("POST", `/v1/business/me/owner-transfers/${transfer.id}/answer`, { accept });
		setAccepting(null);
		if (result.ok) showToast({ message: t(accept ? "answerAccepted" : "answerDeclined") });
		else if (result.error) showToast({ message: result.error, tone: "failed" });
	};
	if (!transfers.data?.length) return null;
	const bodyOf = (transfer: OwnerTransfer) => t("answerBody", { from: transfer.from.name });
	return (
		<div className="flex flex-col gap-3 pb-8">
			{transfers.data.map((transfer) => (
				<Notice
					key={transfer.id}
					tone="warn"
					title={t("answerTitle", { company: transfer.organizationName })}
					action={
						<div className="flex flex-wrap gap-2">
							<Button isBusy={isBusy} onClick={() => void answer(transfer, false)}>
								{t("answerDecline")}
							</Button>
							{!transfer.effectiveAt && (
								<Button variant="primary" onClick={() => setAccepting(transfer)}>
									{t("answerAccept")}
								</Button>
							)}
						</div>
					}>
					<p>
						{transfer.effectiveAt
							? t("answerWaiting", { date: when.dateTime(transfer.effectiveAt) })
							: bodyOf(transfer)}
					</p>
				</Notice>
			))}
			<ConfirmDialog
				isOpen={accepting !== null}
				onClose={() => setAccepting(null)}
				onConfirm={() => accepting && void answer(accepting, true)}
				isBusy={isBusy}
				isDanger={false}
				title={t("answerTitle", { company: accepting?.organizationName ?? "" })}
				body={accepting && bodyOf(accepting)}
				confirmLabel={t("answerAccept")}
			/>
		</div>
	);
}
