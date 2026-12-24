import { useQuery } from "@tanstack/react-query";
import { useState } from "react";
import { useNavigate, useParams } from "react-router";
import type { BusinessRole } from "@shared/domain/permissions";
import { apiFetch, isApiError } from "../../lib/api";
import { useT } from "../../lib/i18n";
import { ApiProvider } from "../../lib/query";
import { signOut, useSession } from "../../lib/session";
import { roleMessages } from "../../nav/messages";
import { Button, ErrorState, LinkButton, Notice, SkeletonRows, showToast } from "../../ui";
import { uiMessages } from "../../ui/messages";
import { AuthFrame } from "./frame";
import { authMessages } from "./messages";

type Invitation = { storeName: string; inviterName: string; role: BusinessRole; isForCurrentUser: boolean | null };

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
	const { token = "" } = useParams();
	const session = useSession();
	const navigate = useNavigate();
	const [isBusy, setIsBusy] = useState(false);
	const isSignedIn = session.status === "signed_in";
	const invitation = useQuery({
		queryKey: ["invitation", token, isSignedIn],
		enabled: session.status !== "loading",
		queryFn: ({ signal }) =>
			apiFetch<Invitation>(`/v1/business/invitations/${encodeURIComponent(token)}`, { signal, isPublic: !isSignedIn }),
	});
	if (invitation.isPending) {
		return (
			<AuthFrame title={ui("loading")}>
				<SkeletonRows count={2} />
			</AuthFrame>
		);
	}
	if (invitation.error) {
		const isGone = isApiError(invitation.error) && ["not_found", "conflict", "invalid"].includes(invitation.error.kind);
		return (
			<AuthFrame title={ui("errorTitle")}>
				{isGone ? (
					<Notice tone="warn">{t("inviteExpired")}</Notice>
				) : (
					<ErrorState error={invitation.error} onRetry={() => void invitation.refetch()} />
				)}
			</AuthFrame>
		);
	}
	const { storeName, inviterName, role: invitedRole, isForCurrentUser } = invitation.data;
	const accept = async () => {
		setIsBusy(true);
		try {
			await apiFetch(`/v1/business/invitations/${encodeURIComponent(token)}/accept`, { method: "POST" });
			void navigate("/app", { replace: true });
		} catch {
			showToast({ message: t("inviteExpired"), tone: "failed" });
		} finally {
			setIsBusy(false);
		}
	};
	return (
		<AuthFrame
			title={t("inviteTitle", { store: storeName })}
			lead={t("inviteBody", { inviter: inviterName, role: role(invitedRole) })}>
			{!isSignedIn ? (
				<LinkButton variant="primary" size="l" to={`/login?next=${encodeURIComponent(`/invite/${token}`)}`}>
					{t("inviteSignIn")}
				</LinkButton>
			) : isForCurrentUser === false ? (
				<>
					<Notice tone="warn">{t("inviteOther", { email: session.email ?? "" })}</Notice>
					<Button size="l" onClick={() => void signOut()}>
						{t("inviteSwitch")}
					</Button>
				</>
			) : (
				<Button variant="primary" size="l" isBusy={isBusy} onClick={() => void accept()}>
					{t("inviteAccept")}
				</Button>
			)}
		</AuthFrame>
	);
}
