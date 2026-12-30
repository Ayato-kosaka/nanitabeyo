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
	const url = `${location.origin}/invite/${sent.token}`;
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
			<div>
				<Button
					icon={<Copy aria-hidden className="size-5" />}
					onClick={() =>
						void navigator.clipboard
							.writeText(url)
							.then(() => showToast({ message: t("linkCopied") }))
							// 写せないブラウザでは、欄を長押しして写せる
							.catch(() => {})
					}>
					{t("linkCopy")}
				</Button>
			</div>
		</div>
	);
}
