import { MoreHorizontal } from "lucide-react";
import { useState } from "react";
import type { InvitationSent, InvitationSummary, RoleAssignment } from "@shared/contracts/identity";
import { useT } from "../../lib/i18n";
import { Badge, Button, IconButton, List, ListRow, Menu, Section, Sheet, showToast } from "../../ui";
import { useSend } from "./api";
import { InvitationLink } from "./InvitationLink";
import { orgMessages } from "./messages";
import { useWhen } from "./when";

/** まだ受けていない招待。1 通も無ければ、見出しごと出さない */
export function InvitationList({
	invitations,
	base,
	timeZone,
	textOf,
}: {
	invitations: readonly InvitationSummary[];
	base: string;
	timeZone: string;
	textOf: (row: RoleAssignment) => string;
}) {
	const t = useT(orgMessages);
	const when = useWhen(timeZone);
	const { send } = useSend();
	const [resent, setResent] = useState<{ sent: InvitationSent; to: InvitationSummary } | null>(null);
	if (invitations.length === 0 && !resent) return null;
	const resend = async (invitation: InvitationSummary) => {
		const result = await send<InvitationSent>("POST", `${base}/invitations/${invitation.id}/resend`);
		if (result.ok) setResent({ sent: result.data, to: invitation });
		else if (result.error) showToast({ message: result.error, tone: "failed" });
	};
	const revoke = async (invitation: InvitationSummary) => {
		const result = await send("DELETE", `${base}/invitations/${invitation.id}`);
		if (result.ok) showToast({ message: t("revokeDone") });
		else if (result.error) showToast({ message: result.error, tone: "failed" });
	};
	return (
		<Section title={t("inviting")}>
			<List label={t("inviting")}>
				{invitations.map((invitation) => (
					<ListRow
						key={invitation.id}
						title={
							<span className="flex flex-wrap items-center gap-2">
								{invitation.name}
								{invitation.status === "expired" && <Badge tone="warn">{t("expired")}</Badge>}
							</span>
						}
						description={
							<span className="flex flex-col">
								<span className="break-all">{invitation.email}</span>
								<span>{invitation.roles.map(textOf).join("、")}</span>
								<span>
									{[
										invitation.status === "pending" && t("expiresOn", { date: when.short(invitation.expiresAt) }),
										invitation.invitedByName && t("invitedBy", { name: invitation.invitedByName }),
									]
										.filter(Boolean)
										.join("・")}
								</span>
							</span>
						}
						trailing={
							invitation.canEdit && (
								<Menu
									label={t("invitationMenu", { name: invitation.name })}
									align="end"
									trigger={
										<IconButton label={t("invitationMenu", { name: invitation.name })}>
											<MoreHorizontal aria-hidden className="size-5" />
										</IconButton>
									}
									groups={[
										{
											items: [
												{ key: "resend", label: t("resend"), onSelect: () => void resend(invitation) },
												{
													key: "revoke",
													label: t("revoke"),
													isDanger: true,
													onSelect: () => void revoke(invitation),
												},
											],
										},
									]}
								/>
							)
						}
					/>
				))}
			</List>
			<Sheet
				isOpen={resent !== null}
				onClose={() => setResent(null)}
				title={t("linkResent")}
				description={resent?.to.name}
				footer={
					<Button variant="primary" onClick={() => setResent(null)}>
						{t("linkDone")}
					</Button>
				}>
				{resent && <InvitationLink sent={resent.sent} email={resent.to.email} timeZone={timeZone} />}
			</Sheet>
		</Section>
	);
}
