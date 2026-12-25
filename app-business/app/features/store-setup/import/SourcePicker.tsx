import { templateCsv } from "@shared/domain/import";
import { IMPORT_TARGETS, type ImportContext, type ImportTarget } from "@shared/contracts/imports";
import { useRef, useState } from "react";
import { Link } from "react-router";
import { useT } from "../../../lib/i18n";
import { useStore } from "../../../lib/store";
import { Button, Field, RadioList, Section, Textarea } from "../../../ui";
import { FormError } from "../SettingsPage";
import { importMessages, targetMessages, targetNotes } from "./messages";
import type { ImportSource } from "./tasks";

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
	context,
	target,
	onTargetChange,
	onPick,
	isBusy,
	error,
}: {
	context: ImportContext;
	target: ImportTarget;
	onTargetChange: (target: ImportTarget) => void;
	onPick: (source: ImportSource) => void;
	isBusy: boolean;
	error: string | null;
}) {
	const t = useT(importMessages);
	const nameOf = useT(targetMessages);
	const noteOf = useT(targetNotes);
	const { store } = useStore();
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
				options={IMPORT_TARGETS.map((value) => ({
					value,
					label: nameOf(value),
					description: noteOf(value),
					disabledReason: value === "menus" && !context.canImportMenus ? t("menuNeedsStore") : undefined,
				}))}
			/>
			{target === "menus" && (
				<p className="text-body text-ink-2">
					{t("menuPhoto")}{" "}
					<Link
						to={`/app/${store.id}/menus/import`}
						className="font-medium text-link hover-fine:underline hover-fine:underline-offset-4">
						{t("menuPhotoLink")}
					</Link>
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
					<Button variant="primary" isBusy={isBusy} onClick={() => input.current?.click()}>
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
