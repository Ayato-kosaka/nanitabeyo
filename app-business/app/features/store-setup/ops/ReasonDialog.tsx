import { useState, type ReactNode } from "react";
import { useT } from "../../../lib/i18n";
import { Button, Dialog, Field, Textarea } from "../../../ui";
import { FormError } from "../SettingsPage";
import { contentMessages } from "./reviewMessages";

/** 理由が必要な操作の確認。掲載の停止と、コメントの削除で使う */
export function ReasonDialog({
	title,
	body,
	label,
	hint,
	confirmLabel,
	maxLength,
	initial = "",
	isBusy,
	error,
	onConfirm,
	onClose,
}: {
	title: string;
	body: ReactNode;
	label: string;
	hint: string;
	confirmLabel: string;
	maxLength: number;
	initial?: string;
	isBusy: boolean;
	error: string | null;
	onConfirm: (reason: string) => void;
	onClose: () => void;
}) {
	const t = useT(contentMessages);
	const [reason, setReason] = useState(initial);
	return (
		<Dialog
			isOpen
			onClose={onClose}
			title={title}
			footer={
				<Button
					variant="danger"
					isBusy={isBusy}
					disabledReason={reason.trim() ? null : t("needReason")}
					onClick={() => onConfirm(reason.trim())}>
					{confirmLabel}
				</Button>
			}>
			{body}
			<FormError text={error} />
			<Field label={label} hint={hint}>
				<Textarea rows={3} value={reason} maxLength={maxLength} onChange={(event) => setReason(event.target.value)} />
			</Field>
		</Dialog>
	);
}
