import { Copy } from "lucide-react";
import type { InvitationSent } from "@shared/contracts/identity";
import { useT } from "../../lib/i18n";
import { Button, DemoBadge, Field, Input, Notice, showToast } from "../../ui";
import { orgMessages } from "./messages";
import { useWhen } from "./when";

/** 作った招待のリンク。この 1 回しか見られないので、写すまでを 1 枚で済ませる */
export function InvitationLink({ sent, email, timeZone }: { sent: InvitationSent; email: string; timeZone: string }) {
	const t = useT(orgMessages);
	const when = useWhen(timeZone);
	const url = urlOf(sent);
	const isPractice = sent.delivery === "practice";
	return (
		<div className="flex flex-col gap-4">
			{isPractice && (
				<div>
					<DemoBadge />
				</div>
			)}
			{sent.delivery === "failed" ? (
				<Notice tone="danger">
					<p>{t("linkFailed", { email })}</p>
				</Notice>
			) : (
				<p className="text-body">{isPractice ? t("linkPractice") : t("linkSent", { email })}</p>
			)}
			<Field label={t("linkLabel")} hint={t("linkOnce", { date: when.date(sent.expiresAt) })}>
				<Input readOnly value={url} onFocus={(event) => event.currentTarget.select()} />
			</Field>
			{!isByHand(sent) && (
				<div>
					<CopyButton sent={sent} />
				</div>
			)}
		</div>
	);
}

const urlOf = (sent: InvitationSent) => `${location.origin}/invite/${sent.token}`;
/** メールが届かないため、リンクを自分で送る必要がある。閉じるとリンクは表示できない */
const isByHand = ({ delivery }: InvitationSent) => delivery === "failed" || delivery === "practice";

/** リンクの面の下の操作。リンクを自分で送るときは、コピーを主な操作にする */
export function InvitationLinkFooter({ sent, onClose }: { sent: InvitationSent; onClose: () => void }) {
	const t = useT(orgMessages);
	return (
		<>
			<Button variant={isByHand(sent) ? "secondary" : "primary"} onClick={onClose}>
				{t("linkDone")}
			</Button>
			{isByHand(sent) && <CopyButton sent={sent} isMain />}
		</>
	);
}

function CopyButton({ sent, isMain = false }: { sent: InvitationSent; isMain?: boolean }) {
	const t = useT(orgMessages);
	return (
		<Button
			variant={isMain ? "primary" : "secondary"}
			icon={<Copy aria-hidden className="size-5" />}
			onClick={() =>
				void navigator.clipboard
					.writeText(urlOf(sent))
					.then(() => showToast({ message: t("linkCopied") }))
					// 写せないブラウザでは、欄を長押しして写せる
					.catch(() => {})
			}>
			{t("linkCopy")}
		</Button>
	);
}
