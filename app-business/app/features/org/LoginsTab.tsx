import { useState } from "react";
import type { RoleAssignment } from "@shared/contracts/identity";
import { storePath } from "../../lib/api";
import { useT } from "../../lib/i18n";
import { useMe, useStore } from "../../lib/store";
import { roleMessages } from "../../nav/messages";
import { Badge, Button, ErrorState, LinkButton, List, ListRow, Section, SkeletonRows } from "../../ui";
import { useInvitations, useMembers } from "./api";
import { InvitationList } from "./InvitationList";
import { InviteSheet } from "./InviteSheet";
import { orgMessages } from "./messages";
import { useRoleText } from "./roles";
import { staffMessages } from "./staffMessages";
import { isStale, useWhen } from "./when";

/** この店に、自分のログインで入れる人。1 店だけの店長は会社の画面を開けないので、ここから見て、ここから招く */
export function LoginsTab() {
	const t = useT(staffMessages);
	const org = useT(orgMessages);
	const role = useT(roleMessages);
	const { store, stores, can } = useStore();
	const me = useMe();
	const when = useWhen(store.timeZone);
	const base = storePath(store.id);
	const members = useMembers(base);
	const invitations = useInvitations(base);
	const [isInviting, setIsInviting] = useState(false);
	const { textOf: textAt } = useRoleText(stores, []);
	// 店舗グループの名前は会社の API でしか取れない。店の画面では役割だけを示す
	const textOf = (row: RoleAssignment) => (row.groupId ? t("viaGroup", { role: role(row.role) }) : textAt(row));
	const failed = [members, invitations].find((query) => query.error && !query.data);
	if (failed) return <ErrorState error={failed.error} onRetry={() => void failed.refetch()} />;
	if (!members.data || !invitations.data) return <SkeletonRows />;
	const canManage = me.data?.organizations
		.find((organization) => organization.id === store.organizationId)
		?.permissions.includes("member:write");
	return (
		<>
			<Section>
				<p className="text-note text-ink-3">{t("loginsBody")}</p>
				<div className="flex flex-wrap gap-2">
					{can("member:invite") && (
						<Button variant="primary" onClick={() => setIsInviting(true)}>
							{t("invite")}
						</Button>
					)}
					{canManage && <LinkButton to="/app/org/members">{t("openMembers")}</LinkButton>}
				</div>
			</Section>
			<InvitationList invitations={invitations.data} base={base} timeZone={store.timeZone} textOf={textOf} />
			<Section title={t("tabLogins")}>
				<List label={t("tabLogins")}>
					{members.data.map((member) => (
						<ListRow
							key={member.id}
							title={
								<span className="flex flex-wrap items-center gap-x-2 gap-y-1">
									{member.name}
									{member.isMe && <Badge>{org("me")}</Badge>}
									{member.status === "suspended" && <Badge tone="danger">{org("suspended")}</Badge>}
								</span>
							}
							description={
								<span className="flex flex-col">
									<span>{member.roles.map(textOf).join("、")}</span>
									<span className={isStale(member.lastActiveAt) ? "font-semibold text-warn" : undefined}>
										{member.lastActiveAt === null
											? org("neverUsed")
											: isStale(member.lastActiveAt)
												? org("stale")
												: `${org("colLast")} ${when.short(member.lastActiveAt)}`}
									</span>
								</span>
							}
						/>
					))}
				</List>
				{!canManage && <p className="text-note text-ink-3">{t("loginsManage")}</p>}
			</Section>
			<InviteSheet isOpen={isInviting} onClose={() => setIsInviting(false)} base={base} timeZone={store.timeZone} />
		</>
	);
}
