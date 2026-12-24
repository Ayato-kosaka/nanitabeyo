import { updatePosInput, type PosConnection } from "@shared/contracts/posConnection";
import { useState } from "react";
import { useT } from "../../../lib/i18n";
import { Button, Field, Section, showToast, Switch, Textarea } from "../../../ui";
import { posMessages } from "./messages";
import { POS_PATH, usePosSend } from "./usePos";

const MAX_ORIGINS = 10;
const isOrigin = (value: string) => updatePosInput.safeParse({ embedOrigins: [value] }).success;

/** レジの画面の中で台帳を開くための設定 */
export function PosEmbed({ connection }: { connection: PosConnection }) {
	const t = useT(posMessages);
	const { send, isBusy } = usePosSend();
	const saved = connection.embedOrigins.join("\n");
	const [text, setText] = useState(saved);
	const [error, setError] = useState<string | null>(null);
	const update = async (input: { embedOrigins?: string[]; showsGuestName?: boolean }) => {
		const sent = await send("PATCH", POS_PATH, input);
		if (sent.ok) showToast({ message: t("saved") });
	};
	const save = () => {
		const embedOrigins = [...new Set(text.split("\n").flatMap((line) => line.trim().replace(/\/$/, "") || []))];
		const wrong = embedOrigins.find((value) => !isOrigin(value));
		if (wrong !== undefined) return setError(t("originInvalid", { value: wrong }));
		if (embedOrigins.length > MAX_ORIGINS) return setError(t("originLimit"));
		setError(null);
		setText(embedOrigins.join("\n"));
		void update({ embedOrigins });
	};
	return (
		<Section title={t("embed")} description={t("embedLead")}>
			<Field label={t("origins")} hint={t("originsHint")} error={error}>
				<Textarea
					rows={3}
					autoComplete="off"
					spellCheck={false}
					value={text}
					onChange={(event) => setText(event.target.value)}
				/>
			</Field>
			<Button className="self-start" variant="primary" isBusy={isBusy} onClick={save}>
				{t("save")}
			</Button>
			<Switch
				label={t("showsName")}
				description={t("showsNameHint")}
				checked={connection.showsGuestName}
				onChange={(showsGuestName) => void update({ showsGuestName })}
			/>
		</Section>
	);
}
