import { useQuery, useQueryClient } from "@tanstack/react-query";
import { useState } from "react";
import { useNavigate, useParams } from "react-router";
import { maskEmail, type InvitationAccepted, type InvitationPreview } from "@shared/contracts/identity";
import { roleSummaryMessages } from "../../features/org/messages";
import { useWhen } from "../../features/org/when";
import { apiFetch, isApiError } from "../../lib/api";
import { useT } from "../../lib/i18n";
import { ApiProvider } from "../../lib/query";
import { signOut, useSession } from "../../lib/session";
import { roleMessages } from "../../nav/messages";
import { Button, ErrorState, Facts, LinkButton, Notice, SkeletonRows } from "../../ui";
import { uiMessages } from "../../ui/messages";
import { AuthFrame } from "./frame";
import { authMessages } from "./messages";

/** 使えない招待は、理由ごとに 「次にすること」 が違う */
const DEAD_ENDS = {
	INVITATION_EXPIRED: "inviteExpired",
	INVITATION_REVOKED: "inviteRevoked",
	INVITATION_USED: "inviteUsed",
	INVITATION_NOT_FOUND: "inviteUnknown",
	MEMBER_SUSPENDED: "inviteSuspended",
} as const;
const deadEnd = (error: unknown) =>
	isApiError(error) ? (DEAD_ENDS[error.code as keyof typeof DEAD_ENDS] ?? null) : null;

export default function InviteScreen() {
	return (
		<ApiProvider>
			<Invite />
		</ApiProvider>
	);
}

function Invite() {
	const t = useT(authMessages);
	const ui = useT(uiMessages);
	const role = useT(roleMessages);
	const summary = useT(roleSummaryMessages);
	// 招かれた人は、まだどの店の人でもない。開いた端末の時刻で期限を見せる
	const when = useWhen(Intl.DateTimeFormat().resolvedOptions().timeZone);
	const { token = "" } = useParams();
	const session = useSession();
	const navigate = useNavigate();
	const client = useQueryClient();
	const [isBusy, setIsBusy] = useState(false);
	const [failure, setFailure] = useState<unknown>(null);
	const path = `/v1/business/invitations/${encodeURIComponent(token)}`;
	const invitation = useQuery({
		queryKey: ["invitation", token],
		queryFn: ({ signal }) => apiFetch<InvitationPreview>(path, { signal, isPublic: true }),
	});
	if (invitation.isPending || session.status === "loading") {
		return (
			<AuthFrame title={ui("loading")}>
				<SkeletonRows count={2} />
			</AuthFrame>
		);
	}
	const end = deadEnd(failure) ?? deadEnd(invitation.error);
	if (end) {
		return (
			<AuthFrame title={t("inviteDeadTitle")} lead={t(end)}>
				{end === "inviteUsed" && (
					<LinkButton variant="primary" size="l" to="/app">
						{t("inviteGoLogin")}
					</LinkButton>
				)}
			</AuthFrame>
		);
	}
	if (!invitation.data) {
		return (
			<AuthFrame title={ui("errorTitle")}>
				<ErrorState error={invitation.error} onRetry={() => void invitation.refetch()} />
			</AuthFrame>
		);
	}
	const { organizationName, inviterName, emailHint, roles, expiresAt } = invitation.data;
	const accept = async () => {
		setIsBusy(true);
		setFailure(null);
		try {
			const { storeId } = await apiFetch<InvitationAccepted>(`${path}/accept`, { method: "POST" });
			// 前に読んだ 「まだ店が無い」 を捨てる。残すと、参加した直後に 「店を登録する」 が出る
			client.clear();
			void navigate(storeId ? `/app/${storeId}/ledger` : "/app", { replace: true });
		} catch (error) {
			setFailure(error);
		} finally {
			setIsBusy(false);
		}
	};
	const signedInEmail = session.status === "signed_in" ? session.email : null;
	const isOther = signedInEmail !== null && maskEmail(signedInEmail) !== emailHint;
	return (
		<AuthFrame
			title={t("inviteTitle", { organization: organizationName })}
			lead={inviterName ? t("inviteBody", { inviter: inviterName }) : t("inviteBodyUnknown")}>
			<Facts
				items={[
					{
						label: t("inviteRole"),
						value: (
							<ul className="flex flex-col gap-1.5">
								{roles.map((row) => (
									<li key={`${row.scopeName}${row.role}`} className="flex flex-col">
										<span className="font-semibold">
											{t("inviteRoleAt", { scope: row.scopeName ?? t("inviteAllStores"), role: role(row.role) })}
										</span>
										<span className="text-note text-ink-3">{summary(row.role)}</span>
									</li>
								))}
							</ul>
						),
					},
					{ label: t("inviteTo"), value: emailHint },
					{ label: t("inviteUntil"), value: t("inviteUntilValue", { date: when.date(expiresAt) }) },
				]}
			/>
			{failure !== null && (
				<div role="alert">
					<Notice tone="danger">{t("inviteFailed")}</Notice>
				</div>
			)}
			{session.status !== "signed_in" ? (
				<div className="flex flex-col gap-2">
					<LinkButton variant="primary" size="l" to={`/login?next=${encodeURIComponent(`/invite/${token}`)}`}>
						{t("inviteSignIn")}
					</LinkButton>
					<p className="text-note text-ink-3">{t("inviteSignInHint")}</p>
				</div>
			) : (
				<div className="flex flex-col gap-3">
					{isOther && (
						<Notice tone="warn" title={t("inviteOther", { email: signedInEmail })}>
							{t("inviteOtherBody")}
						</Notice>
					)}
					<Button variant="primary" size="l" isBusy={isBusy} onClick={() => void accept()}>
						{t(isOther ? "inviteAcceptAs" : "inviteAccept")}
					</Button>
					{isOther && (
						<Button size="l" onClick={() => void signOut()}>
							{t("inviteSwitch")}
						</Button>
					)}
				</div>
			)}
		</AuthFrame>
	);
}
