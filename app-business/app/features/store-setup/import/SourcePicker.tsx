import { templateCsv } from "@shared/domain/import";
import { useRef, useState } from "react";
import { useT } from "../../../lib/i18n";
import { useStore } from "../../../lib/store";
import { Button, Field, RadioList, Section, Textarea, TextLink } from "../../../ui";
import { FormError } from "../SettingsPage";
import { importMessages, targetMessages, targetNotes } from "./messages";
import { FILE_TARGETS, type FileTarget, type ImportSource } from "./tasks";

const MAX_BYTES = 20 * 1024 * 1024;

export function downloadCsv(text: string, fileName: string): void {
	const url = URL.createObjectURL(new Blob([text], { type: "text/csv" }));
	const link = document.createElement("a");
	link.href = url;
	link.download = fileName;
	link.click();
	URL.revokeObjectURL(url);
}

export function SourcePicker({
	target,
	onTargetChange,
	onPick,
	isBusy,
	error,
}: {
	target: FileTarget;
	onTargetChange: (target: FileTarget) => void;
	onPick: (source: ImportSource) => void;
	isBusy: boolean;
	error: string | null;
}) {
	const t = useT(importMessages);
	const nameOf = useT(targetMessages);
	const noteOf = useT(targetNotes);
	const { store, can } = useStore();
	const input = useRef<HTMLInputElement>(null);
	const [pasted, setPasted] = useState<string | null>(null);
	const [sizeError, setSizeError] = useState<string | null>(null);
	const pick = async (file: File) => {
		const isTooLarge = file.size > MAX_BYTES;
		setSizeError(isTooLarge ? t("tooLarge") : null);
		if (!isTooLarge) onPick({ fileName: file.name, content: new Uint8Array(await file.arrayBuffer()) });
	};
	return (
		<Section title={t("start")}>
			<RadioList
				label={t("targetLabel")}
				value={target}
				onChange={onTargetChange}
				options={FILE_TARGETS.map((value) => ({ value, label: nameOf(value), description: noteOf(value) }))}
			/>
			{can("menu:write") && (
				<p className="text-body text-ink-2">
					{t("menuElsewhere")} <TextLink to={`/app/${store.id}/menus/import`}>{t("menuLink")}</TextLink>
				</p>
			)}
			<div className="relative flex flex-col gap-3 pt-3">
				<h3 className="text-body font-bold">{t("fileTitle")}</h3>
				<p className="max-w-[60ch] text-note text-ink-3">{t("fileBody")}</p>
				<FormError text={sizeError ?? error} />
				<input
					ref={input}
					type="file"
					className="sr-only"
					tabIndex={-1}
					aria-hidden
					accept=".csv,.tsv,.txt,text/csv,text/plain,text/tab-separated-values"
					onChange={(event) => {
						const file = event.target.files?.[0];
						event.target.value = "";
						if (file) void pick(file);
					}}
				/>
				<div className="flex flex-wrap gap-2">
					<Button isBusy={isBusy} onClick={() => input.current?.click()}>
						{isBusy ? t("reading") : t("pickFile")}
					</Button>
					<Button onClick={() => setPasted((text) => (text === null ? "" : null))}>{t("paste")}</Button>
					<Button
						variant="quiet"
						onClick={() => downloadCsv(templateCsv(target), t("templateFile", { target: nameOf(target) }))}>
						{t("template")}
					</Button>
				</div>
				{pasted !== null && (
					<div className="flex flex-col items-start gap-3">
						<Field label={t("pasteLabel")} hint={t("pasteHint")} className="w-full">
							<Textarea rows={6} value={pasted} onChange={(event) => setPasted(event.target.value)} autoFocus />
						</Field>
						<Button
							isBusy={isBusy}
							disabledReason={pasted.trim() === "" ? t("pasteEmpty") : null}
							onClick={() => onPick({ fileName: t("pastedName"), content: pasted })}>
							{t("pasteDone")}
						</Button>
					</div>
				)}
			</div>
		</Section>
	);
}
