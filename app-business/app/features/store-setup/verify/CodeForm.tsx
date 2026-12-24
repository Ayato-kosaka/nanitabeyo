import { useState, type FormEvent } from "react";
import { useT } from "../../../lib/i18n";
import { Button, Field, Input } from "../../../ui";
import { verifyMessages } from "./messages";

/** 6 桁を入れる欄。全角・空白つきでもそのまま通す。6 桁そろうまで押せないことを、押す前に見せる */
export function CodeForm({
	title,
	hint,
	error,
	isBusy,
	onSubmit,
}: {
	title: string;
	hint?: string;
	error: string | null;
	isBusy: boolean;
	onSubmit: (code: string) => void;
}) {
	const t = useT(verifyMessages);
	const [text, setText] = useState("");
	const code = text.normalize("NFKC").replace(/\D/g, "");
	const submit = (event: FormEvent) => {
		event.preventDefault();
		if (code.length === 6) onSubmit(code);
	};
	return (
		<form onSubmit={submit} className="flex flex-col gap-3">
			<Field label={title} hint={hint} error={error}>
				<Input
					inputMode="numeric"
					autoComplete="one-time-code"
					maxLength={12}
					value={text}
					onChange={(event) => setText(event.target.value)}
					className="!w-44 text-center font-bold tabular-nums"
				/>
			</Field>
			<Button
				type="submit"
				variant="primary"
				className="self-start"
				isBusy={isBusy}
				disabledReason={code.length === 6 ? null : t("code")}
				hideReason>
				{t("confirm")}
			</Button>
		</form>
	);
}
