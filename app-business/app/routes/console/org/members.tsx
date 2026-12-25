import { useState } from "react";
import type { MemberSummary } from "@shared/contracts/identity";
import { orgPath, useInvitations, useMembers, useStoreGroups } from "../../../features/org/api";
import { InvitationList } from "../../../features/org/InvitationList";
import { InviteSheet } from "../../../features/org/InviteSheet";
import { MemberSheet } from "../../../features/org/MemberSheet";
import { orgMessages } from "../../../features/org/messages";
import { OrgPage, type Organization } from "../../../features/org/OrgPage";
import { OwnershipSection, PendingTransfer } from "../../../features/org/OwnershipSection";
import { useRoleText } from "../../../features/org/roles";
import { isStale, timeZoneOf, useWhen } from "../../../features/org/when";
import { useT } from "../../../lib/i18n";
import { uiMessages } from "../../../ui/messages";
import { Badge, Button, EmptyState, ErrorState, SearchField, Section, SkeletonRows, Table } from "../../../ui";

export default function OrgMembersScreen() {
	const t = useT(orgMessages);
	const [isInviting, setIsInviting] = useState(false);
	return (
		<OrgPage
			title={t("membersTitle")}
			lead={t("membersLead")}
			permission="member:read"
			actions={({ can }) =>
				can("member:write") && (
					<Button variant="primary" onClick={() => setIsInviting(true)}>
						{t("invite")}
					</Button>
				)
			}>
			{(organization) => (
				<Members organization={organization} isInviting={isInviting} onInvited={() => setIsInviting(false)} />
			)}
		</OrgPage>
	);
}

function Members({
	organization,
	isInviting,
	onInvited,
}: {
	organization: Organization;
	isInviting: boolean;
	onInvited: () => void;
}) {
	const t = useT(orgMessages);
	const ui = useT(uiMessages);
	const base = orgPath(organization.id);
	const { stores, can } = organization;
	const timeZone = timeZoneOf(stores);
	const when = useWhen(timeZone);
	const members = useMembers(base);
	const invitations = useInvitations(base);
	const groups = useStoreGroups(organization.id);
	const { textOf } = useRoleText(stores, groups.data ?? []);
	const [text, setText] = useState("");
	const [openedId, setOpenedId] = useState<string | null>(null);

	const failed = [members, invitations, groups].find((query) => query.error && !query.data);
	if (failed) return <ErrorState error={failed.error} onRetry={() => void failed.refetch()} />;
	if (!members.data || !invitations.data || !groups.data) return <SkeletonRows />;
	const word = text.trim().toLowerCase();
	const shown = members.data.filter(
		(member) => member.name.toLowerCase().includes(word) || member.email?.toLowerCase().includes(word),
	);
	const opened = members.data.find((member) => member.id === openedId);
	return (
		<>
			<PendingTransfer organizationId={organization.id} canCancel={can("owner:transfer")} when={when} />
			<InvitationList invitations={invitations.data} base={base} timeZone={timeZone} textOf={textOf} />
			<Section title={invitations.data.length > 0 ? t("membersTitle") : undefined}>
				{members.data.length > 8 && (
					<div className="max-w-80">
						<SearchField label={t("searchMembers")} value={text} onChange={setText} />
					</div>
				)}
				<Table<MemberSummary>
					caption={t("membersTitle")}
					rows={shown}
					rowKey={(member) => member.id}
					rowLabel={(member) => t("editMember", { name: member.name })}
					onRowClick={(member) => setOpenedId(member.id)}
					empty={<EmptyState title={ui("noResults")} />}
					columns={[
						{
							key: "name",
							header: t("colName"),
							isTitle: true,
							width: "34%",
							cell: (member) => (
								<span className="flex flex-col">
									<span className="flex flex-wrap items-center gap-x-2 gap-y-1">
										{member.name}
										{member.isMe && <Badge>{t("me")}</Badge>}
										{member.status === "suspended" && <Badge tone="danger">{t("suspended")}</Badge>}
									</span>
									<span className="text-note font-normal break-all text-ink-3">{member.email}</span>
								</span>
							),
						},
						{
							key: "roles",
							header: t("colRoles"),
							cell: (member) => (
								<span className="flex flex-col">
									{member.roles.map((row) => (
										<span key={textOf(row)}>{textOf(row)}</span>
									))}
								</span>
							),
						},
						{
							key: "last",
							header: t("colLast"),
							cell: (member) =>
								member.lastActiveAt === null ? (
									<span className="text-ink-3">{t("neverUsed")}</span>
								) : (
									<span className="flex flex-col">
										{when.date(member.lastActiveAt)}
										{isStale(member.lastActiveAt) && (
											<span className="text-note font-semibold text-warn">{t("stale")}</span>
										)}
									</span>
								),
						},
						{
							key: "factor",
							header: t("colFactor"),
							cell: (member) => (member.hasSecondFactor ? t("factorOn") : t("factorOff")),
						},
					]}
				/>
			</Section>
			<OwnershipSection
				organizationId={organization.id}
				members={members.data}
				canTransfer={can("owner:transfer")}
				when={when}
			/>
			<InviteSheet
				isOpen={isInviting}
				onClose={onInvited}
				base={base}
				timeZone={timeZone}
				company={{ stores, groups: groups.data }}
			/>
			{opened && (
				<MemberSheet
					key={opened.id}
					member={opened}
					onClose={() => setOpenedId(null)}
					organizationId={organization.id}
					stores={stores}
					groups={groups.data}
					timeZone={timeZone}
					canEditPeople={can("member:write")}
					canResetFactor={can("security:write")}
				/>
			)}
		</>
	);
}
