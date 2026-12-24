import { useRef, useState, type ReactNode } from "react";
import { Button, Field, Notice, showToast, Textarea } from "../../ui";
import { useSend } from "../org/api";

/** 返信。送信に失敗しても書いた文は残し、同じ id で送り直す（電波が切れても 2 通にならない） */
export function ReplyForm({
	path,
	label,
	hint,
	sendLabel,
	sentLabel,
	needBody,
	children,
}: {
	path: string;
	label: string;
	hint: string;
	sendLabel: string;
	sentLabel: string;
	needBody: string;
	children?: ReactNode;
}) {
	const { send, isBusy } = useSend();
	const [body, setBody] = useState("");
	const [hasTried, setHasTried] = useState(false);
	const [error, setError] = useState<string | null>(null);
	const id = useRef(crypto.randomUUID());
	const submit = async () => {
		setHasTried(true);
		setError(null);
		if (body.trim() === "") return;
		const result = await send("POST", path, { id: id.current, body: body.trim() });
		if (!result.ok) return setError(result.error);
		id.current = crypto.randomUUID();
		setBody("");
		setHasTried(false);
		showToast({ message: sentLabel });
	};
	return (
		<div className="flex flex-col gap-3 pt-5">
			{error && (
				<div role="alert">
					<Notice tone="danger">{error}</Notice>
				</div>
			)}
			<Field label={label} hint={hint} error={hasTried && body.trim() === "" ? needBody : null}>
				<Textarea
					value={body}
					className="min-h-24"
					maxLength={5000}
					onChange={(event) => setBody(event.target.value)}
				/>
			</Field>
			<div className="flex flex-wrap gap-2">
				<Button variant="primary" isBusy={isBusy} onClick={() => void submit()}>
					{sendLabel}
				</Button>
				{children}
			</div>
		</div>
	);
}
