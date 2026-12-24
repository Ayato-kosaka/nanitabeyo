import type { ReactNode } from "react";
import { useT } from "../../../lib/i18n";
import { Button, Dialog } from "../../../ui";
import { posMessages } from "./messages";
import { useCopy } from "./usePos";

/** レジに入力する値を 1 つだけ見せる。閉じたら、この画面のどこにも残さない */
export function SecretDialog({
	title,
	body,
	secret,
	onClose,
	action,
}: {
	title: string;
	body: string;
	secret: string | null;
	onClose: () => void;
	action?: ReactNode;
}) {
	const t = useT(posMessages);
	const copy = useCopy();
	return (
		<Dialog
			isOpen={secret !== null}
			onClose={onClose}
			title={title}
			footer={
				<>
					<Button onClick={onClose}>{t("close")}</Button>
					<Button variant="primary" onClick={() => secret && void copy(secret)}>
						{t("copy")}
					</Button>
				</>
			}>
			<p className="text-body">{body}</p>
			<code
				data-testid="pos-secret"
				className="rounded-m border border-line-strong bg-surface-2 px-3 py-3 font-mono text-body break-all select-all">
				{secret}
			</code>
			{action}
		</Dialog>
	);
}
