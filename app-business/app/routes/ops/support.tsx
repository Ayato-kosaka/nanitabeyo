import { useInfiniteQuery } from "@tanstack/react-query";
import { useState } from "react";
import { useSearchParams } from "react-router";
import {
	OWNER_RECOVERY_BASES,
	type SupportOrganization,
	type SupportThread,
	type SupportThreadDetail,
} from "@shared/contracts/alerts";
import type { Page as PageOf } from "@shared/contracts/common";
import { usePeopleQuery, useSend } from "../../features/org/api";
import { useWhen } from "../../features/org/when";
import { Loaded } from "../../features/store-setup/SettingsPage";
import { Messages } from "../../features/support/Messages";
import { basisMessages, opsSupportMessages } from "../../features/support/messages";
import { ReplyForm } from "../../features/support/ReplyForm";
import { apiFetch } from "../../lib/api";
import { useT } from "../../lib/i18n";
import {
	Badge,
	Button,
	ChipGroup,
	EmptyState,
	ErrorState,
	Facts,
	Field,
	List,
	ListRow,
	Notice,
	Page,
	Section,
	Select,
	showToast,
	SkeletonRows,
} from "../../ui";

const PATH = "/v1/admin/support-threads";
const STATUSES = ["open", "waiting", "closed"] as const;
type Status = (typeof STATUSES)[number];
const NONE = { open: "noneOpen", waiting: "noneWaiting", closed: "noneClosed" } as const;

export default function OpsSupportScreen() {
	const [params] = useSearchParams();
	const id = params.get("thread");
	return id ? <Detail id={id} /> : <Threads />;
}

function Threads() {
	const t = useT(opsSupportMessages);
	const when = useWhen("Asia/Tokyo");
	const [status, setStatus] = useState<Status>("open");
	const threads = useInfiniteQuery({
		queryKey: ["people", PATH, status],
		networkMode: "always",
		initialPageParam: undefined as string | undefined,
		queryFn: ({ pageParam, signal }) =>
			apiFetch<PageOf<SupportThread>>(PATH, { query: { status, cursor: pageParam }, signal }),
		getNextPageParam: (page) => page.nextCursor ?? undefined,
	});
	const items = threads.data?.pages.flatMap((page) => page.items) ?? [];
	return (
		<Page title={t("title")} lead={t("lead")} width="form">
			<div className="flex flex-col gap-5">
				<ChipGroup
					label={t("filter")}
					value={status}
					onChange={setStatus}
					options={STATUSES.map((value) => ({ value, label: t(value) }))}
				/>
				{threads.isPending ? (
					<SkeletonRows />
				) : !threads.data ? (
					<ErrorState error={threads.error} onRetry={() => void threads.refetch()} />
				) : items.length === 0 ? (
					<EmptyState title={t(NONE[status])} />
				) : (
					<List label={t("title")}>
						{items.map((thread) => (
							<ListRow
								key={thread.id}
								to={`/ops/support?thread=${thread.id}`}
								title={thread.subject}
								description={[
									when.dateTime(thread.lastMessageAt),
									thread.organizationName,
									thread.storeName,
									thread.code,
								]
									.filter(Boolean)
									.join("・")}
							/>
						))}
					</List>
				)}
				{threads.hasNextPage && (
					<Button
						className="self-start"
						isBusy={threads.isFetchingNextPage}
						onClick={() => void threads.fetchNextPage()}>
						{t("more")}
					</Button>
				)}
			</div>
		</Page>
	);
}

function Detail({ id }: { id: string }) {
	const t = useT(opsSupportMessages);
	const when = useWhen("Asia/Tokyo");
	const { send, isBusy } = useSend();
	const path = `${PATH}/${encodeURIComponent(id)}`;
	const thread = usePeopleQuery<SupportThreadDetail>(path, { refetchMs: 30_000 });
	const close = async () => {
		const result = await send("POST", `${path}/close`);
		if (result.ok) showToast({ message: t("closeDone") });
		else if (result.error) showToast({ message: result.error, tone: "failed" });
	};
	return (
		<Page
			title={thread.data?.subject ?? t("title")}
			backTo={{ to: "/ops/support", label: t("title") }}
			width="form"
			actions={thread.data && <Badge>{t(thread.data.status)}</Badge>}>
			<Loaded query={thread}>
				{(data) => (
					<>
						<Section>
							<Facts
								items={[
									{ label: t("number"), value: data.code },
									{
										label: t("from"),
										value: [data.organizationName, data.storeName, data.createdByName].filter(Boolean).join("・"),
									},
									...(data.screen ? [{ label: t("screen"), value: data.screen }] : []),
									...(data.appVersion ? [{ label: t("version"), value: data.appVersion }] : []),
								]}
							/>
						</Section>
						<Section>
							<Messages messages={data.messages} when={when} />
							<ReplyForm
								path={`${path}/messages`}
								label={t("reply")}
								hint={t("replyHint")}
								sendLabel={t("send")}
								sentLabel={t("sent")}
								needBody={t("needBody")}>
								{data.status !== "closed" && (
									<Button isBusy={isBusy} onClick={() => void close()}>
										{t("close")}
									</Button>
								)}
							</ReplyForm>
						</Section>
						<OrganizationSection id={data.organizationId} />
					</>
				)}
			</Loaded>
		</Page>
	);
}

function OrganizationSection({ id }: { id: string }) {
	const t = useT(opsSupportMessages);
	const when = useWhen("Asia/Tokyo");
	const path = `/v1/admin/organizations/${id}`;
	const organization = usePeopleQuery<SupportOrganization>(path);
	return (
		<Loaded query={organization}>
			{(data) => (
				<>
					<Section title={t("organization")} description={data.name}>
						<List label={t("members")}>
							{data.members.map((member) => (
								<ListRow
									key={member.id}
									title={
										<span className="flex flex-wrap items-center gap-2">
											{member.name}
											{member.isOwner && <Badge>{t("owner")}</Badge>}
											{member.status === "suspended" && <Badge tone="danger">{t("suspended")}</Badge>}
										</span>
									}
									description={
										member.lastActiveAt ? t("lastActive", { date: when.date(member.lastActiveAt) }) : t("neverUsed")
									}
								/>
							))}
						</List>
					</Section>
					{(data.canRecover || data.recovery) && <Recovery path={path} organization={data} />}
				</>
			)}
		</Loaded>
	);
}

function Recovery({ path, organization }: { path: string; organization: SupportOrganization }) {
	const t = useT(opsSupportMessages);
	const basisName = useT(basisMessages);
	const when = useWhen("Asia/Tokyo");
	const { send, isBusy } = useSend();
	const [toMemberId, setToMemberId] = useState<string | null>(null);
	const [basis, setBasis] = useState<(typeof OWNER_RECOVERY_BASES)[number] | null>(null);
	const [error, setError] = useState<string | null>(null);
	const { recovery } = organization;
	const act = async (
		method: "POST" | "DELETE",
		url: string,
		done: "recoveryDone" | "recoveryApproved" | "recoveryCancelled",
		body?: object,
	) => {
		setError(null);
		const result = await send(method, url, body);
		if (result.ok) showToast({ message: t(done) });
		else setError(result.error);
	};
	return (
		<Section title={t("recovery")} description={t("recoveryHint")}>
			{error && (
				<div role="alert">
					<Notice tone="danger">{error}</Notice>
				</div>
			)}
			{recovery ? (
				<Notice
					tone="warn"
					action={
						organization.canRecover && (
							<span className="flex flex-wrap gap-2">
								{!recovery.effectiveAt && !recovery.requestedByMe && (
									<Button
										variant="primary"
										isBusy={isBusy}
										onClick={() =>
											void act("POST", `/v1/admin/owner-recoveries/${recovery.transferId}/approve`, "recoveryApproved")
										}>
										{t("recoveryApprove")}
									</Button>
								)}
								<Button
									isBusy={isBusy}
									onClick={() =>
										void act("DELETE", `${path}/owner-recovery/${recovery.transferId}`, "recoveryCancelled")
									}>
									{t("recoveryCancel")}
								</Button>
							</span>
						)
					}>
					{recovery.effectiveAt
						? t("recoveryScheduled", { name: recovery.toName, date: when.dateTime(recovery.effectiveAt) })
						: t("recoveryWaiting", { name: recovery.toName })}
				</Notice>
			) : (
				<div className="flex flex-col gap-4">
					<Field label={t("recoveryTo")}>
						<Select
							value={toMemberId}
							placeholder={t("choose")}
							onChange={setToMemberId}
							options={organization.members
								.filter((member) => !member.isOwner && member.status === "active")
								.map((member) => ({ value: member.id, label: member.name }))}
						/>
					</Field>
					<Field label={t("recoveryBasis")}>
						<Select
							value={basis}
							placeholder={t("choose")}
							onChange={setBasis}
							options={OWNER_RECOVERY_BASES.map((value) => ({ value, label: basisName(value) }))}
						/>
					</Field>
					<Button
						className="self-start"
						isBusy={isBusy}
						disabledReason={toMemberId && basis ? null : t("needChoice")}
						onClick={() => void act("POST", `${path}/owner-recovery`, "recoveryDone", { toMemberId, basis })}>
						{t("recoveryRun")}
					</Button>
				</div>
			)}
		</Section>
	);
}
