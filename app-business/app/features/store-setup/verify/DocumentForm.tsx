import { useRef, useState } from "react";
import type { VerificationState } from "@shared/contracts/stores";
import { useT } from "../../../lib/i18n";
import { Button, showToast } from "../../../ui";
import { useStoreSend } from "../api";
import { FormError } from "../SettingsPage";
import { verifyMessages } from "./messages";

const MAX_BYTES = 10 * 1024 * 1024;

export function DocumentForm({ storeId, onDone }: { storeId: string; onDone: () => void }) {
	const t = useT(verifyMessages);
	const { send, isBusy } = useStoreSend(storeId);
	const input = useRef<HTMLInputElement>(null);
	const [file, setFile] = useState<File | null>(null);
	const [error, setError] = useState<string | null>(null);
	const submit = async () => {
		if (!file) return;
		setError(null);
		const result = await send<VerificationState>("POST", "/verification/documents", file, { timeoutMs: 120_000 });
		if (!result.ok) return setError(result.error);
		showToast({ message: t("reviewTitle") });
		onDone();
	};
	return (
		<div className="relative flex flex-col gap-3">
			<p className="text-body">{t("documentBody")}</p>
			<FormError text={error} />
			<input
				ref={input}
				type="file"
				className="sr-only"
				tabIndex={-1}
				aria-hidden
				accept="application/pdf,image/jpeg,image/png"
				onChange={(event) => {
					const next = event.target.files?.[0] ?? null;
					event.target.value = "";
					if (!next) return;
					const isTooLarge = next.size > MAX_BYTES;
					setError(isTooLarge ? t("documentTooLarge") : null);
					setFile(isTooLarge ? null : next);
				}}
			/>
			<div className="flex flex-wrap items-center gap-3">
				<Button onClick={() => input.current?.click()}>{t("documentPick")}</Button>
				{file && <span className="min-w-0 truncate text-body font-semibold">{file.name}</span>}
			</div>
			{file && (
				<Button variant="primary" className="self-start" isBusy={isBusy} onClick={() => void submit()}>
					{isBusy ? t("documentSending") : t("documentSend")}
				</Button>
			)}
			<p className="text-note text-ink-3">{t("documentLimit")}</p>
		</div>
	);
}
