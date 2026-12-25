import { useQueryClient } from "@tanstack/react-query";
import { useState } from "react";
import { useNavigate } from "react-router";
import { CLOSE_REASONS, type CloseReason, type ClosingStatus } from "@shared/contracts/company";
import { ActionRow } from "../../../features/org/ActionRow";
import { orgPath, usePeopleQuery, useSend } from "../../../features/org/api";
import { closeReasonMessages, companyMessages } from "../../../features/org/companyMessages";
import { DataExportButton } from "../../../features/org/DataExportButton";
import { OrgPage, type Organization } from "../../../features/org/OrgPage";
import { Loaded } from "../../../features/store-setup/SettingsPage";
import { useLocale, useT } from "../../../lib/i18n";
import { formatDate } from "../../../lib/time";
import {
	Button,
	Dialog,
	Field,
	FormStack,
	Input,
	LinkButton,
	List,
	ListRow,
	Notice,
	Section,
	Select,
	showToast,
	Textarea,
} from "../../../ui";

export default function LeaveScreen() {
	const t = useT(companyMessages);
	return (
		<OrgPage title={t("leaveTitle")} lead={t("leaveLead")} permission="store:close" width="form">
			{(organization) => <Leave organization={organization} />}
		</OrgPage>
	);
}

function Leave({ organization }: { organization: Organization }) {
	const t = useT(companyMessages);
	const { id, stores, can } = organization;
	const closing = usePeopleQuery<ClosingStatus>(orgPath(id, "/closing"));
	const own = stores.filter((store) => store.status !== "practice" && store.status !== "closed");
	return (
		<>
			{own.length > 0 && (
				<Section title={t("pauseSection")} description={t("pauseBody")}>
					<List label={t("pauseSection")}>
						{own.map((store) => (
							<ActionRow key={store.id} title={store.name}>
								<LinkButton to={`/app/${store.id}/settings/reception`}>{t("pauseReception")}</LinkButton>
								<LinkButton to={`/app/${store.id}/page/holidays`}>{t("pauseHolidays")}</LinkButton>
							</ActionRow>
						))}
					</List>
				</Section>
			)}
			{can("guest:export") && (
				<Section title={t("exportSection")} description={t("exportHint")}>
					<div>
						<DataExportButton path={orgPath(id, "/exports")} />
					</div>
				</Section>
			)}
			<Section title={t("closeSection")}>
				<div className="flex flex-col gap-2 text-body">
					<p>{t("closeBody")}</p>
					<p>{t("closeAfter")}</p>
				</div>
				<Loaded query={closing}>
					{(status) => <Close organization={organization} status={status} canClose={can("organization:close")} />}
				</Loaded>
			</Section>
		</>
	);
}

function Close({
	organization,
	status,
	canClose,
}: {
	organization: Organization;
	status: ClosingStatus;
	canClose: boolean;
}) {
	const t = useT(companyMessages);
	const locale = useLocale();
	const [isOpen, setIsOpen] = useState(false);
	const count = status.stores.reduce((sum, store) => sum + store.upcomingCount, 0);
	return (
		<>
			{status.stores.length > 0 && (
				<List label={t("upcoming")}>
					{status.stores.map((store) => (
						<ListRow
							key={store.id}
							to={store.upcomingCount > 0 ? `/app/${store.id}/ledger/list` : undefined}
							title={store.name}
							description={`${t("upcoming")}: ${
								store.upcomingCount === 0
									? t("upcomingNone")
									: t("upcomingCount", {
											n: store.upcomingCount,
											date: store.lastServiceDate ? formatDate(store.lastServiceDate, locale) : "",
										})
							}`}
						/>
					))}
				</List>
			)}
			{status.hasPayoutAccount && <Notice>{t("closePayout")}</Notice>}
			{!canClose ? (
				<Notice>{t("closeOwnerOnly")}</Notice>
			) : count > 0 ? (
				<Notice tone="warn">{t("upcomingBlock", { n: count })}</Notice>
			) : (
				<div>
					<Button variant="danger" onClick={() => setIsOpen(true)}>
						{t("closeOpen")}
					</Button>
				</div>
			)}
			{isOpen && <CloseDialog organization={organization} onClose={() => setIsOpen(false)} />}
		</>
	);
}

function CloseDialog({ organization, onClose }: { organization: Organization; onClose: () => void }) {
	const t = useT(companyMessages);
	const reasonText = useT(closeReasonMessages);
	const { send, isBusy } = useSend();
	const client = useQueryClient();
	const navigate = useNavigate();
	const [confirmName, setConfirmName] = useState("");
	const [reason, setReason] = useState<CloseReason | "none">("none");
	const [note, setNote] = useState("");
	const [error, setError] = useState<string | null>(null);
	const close = async () => {
		setError(null);
		const result = await send("POST", orgPath(organization.id, "/close"), {
			confirmName,
			reason: reason === "none" ? null : reason,
			note: note.trim() || null,
		});
		if (!result.ok) return setError(result.error);
		showToast({ message: t("closeDone") });
		await client.invalidateQueries();
		void navigate("/app?all=1");
	};
	return (
		<Dialog
			isOpen
			onClose={onClose}
			title={t("closeTitle", { name: organization.name })}
			footer={
				<Button
					variant="danger"
					isBusy={isBusy}
					disabledReason={confirmName.trim() === "" ? t("closeName") : null}
					onClick={() => void close()}>
					{t("closeRun")}
				</Button>
			}>
			<FormStack>
				{error && (
					<div role="alert">
						<Notice tone="danger">{error}</Notice>
					</div>
				)}
				<p className="text-body text-ink-2">{t("closeBody")}</p>
				<Field label={t("closeName")} hint={t("closeNameHint", { name: organization.name })} isRequired>
					<Input value={confirmName} autoComplete="off" onChange={(event) => setConfirmName(event.target.value)} />
				</Field>
				<Field label={t("closeReason")} showOptional>
					<Select<CloseReason | "none">
						value={reason}
						onChange={setReason}
						options={[
							{ value: "none", label: t("closeReasonNone") },
							...CLOSE_REASONS.map((value) => ({ value, label: reasonText(value) })),
						]}
					/>
				</Field>
				<Field label={t("closeNote")} showOptional>
					<Textarea
						className="min-h-20"
						value={note}
						maxLength={400}
						onChange={(event) => setNote(event.target.value)}
					/>
				</Field>
			</FormStack>
		</Dialog>
	);
}
