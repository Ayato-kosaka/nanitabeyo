import { addDays } from "@shared/domain/serviceDate";
import type { LedgerState } from "@shared/domain/ledger/types";
import { useState } from "react";
import { useT } from "../../../lib/i18n";
import { formatDate } from "../../../lib/time";
import { useNotes, type NoteItem } from "../../../offline";
import { Button, Checkbox, Field, Select, Sheet, showToast, Textarea } from "../../../ui";
import { notesMessages } from "./messages";
import { useNoteAuthor } from "./useNoteAuthor";

const NONE = "none";
/** 登録した日から、あと何日出し続けるか */
const SPANS = [0, 1, 2, 6, 13, 29];

/** 登録と編集で同じ画面。編集では note を渡す */
export function NoteForm({
	date,
	periods,
	note,
	onClose,
}: {
	date: string;
	periods: LedgerState["periods"];
	note?: NoteItem;
	onClose: () => void;
}) {
	const t = useT(notesMessages);
	const notes = useNotes();
	const askAuthor = useNoteAuthor();
	const serviceDate = note?.serviceDate ?? date;
	const [body, setBody] = useState(note?.body ?? "");
	const [isPinned, setIsPinned] = useState(note?.isPinned ?? false);
	const [until, setUntil] = useState(note?.showUntil ?? serviceDate);
	const [periodId, setPeriodId] = useState(note?.servicePeriodId ?? NONE);
	const [isTried, setIsTried] = useState(false);
	const untils = [...new Set([...SPANS.map((days) => addDays(serviceDate, days)), until])].sort();
	const save = async () => {
		setIsTried(true);
		const text = body.trim();
		if (!text) return;
		const author = await askAuthor();
		if (!author) return;
		const values = {
			body: text,
			isPinned,
			showUntil: until === serviceDate ? null : until,
			servicePeriodId: periodId === NONE ? null : periodId,
		};
		onClose();
		const isSaved = note
			? await notes.update(note.id, values)
			: await notes.create({ id: crypto.randomUUID(), serviceDate, ...values }, author.name);
		showToast({ message: t(!isSaved ? "keptOnDevice" : note ? "updated" : "saved") });
	};
	return (
		<Sheet
			isOpen
			onClose={onClose}
			title={t(note ? "editTitle" : "addTitle")}
			footer={
				<Button variant="primary" size="l" isFullWidth onClick={() => void save()}>
					{t(note ? "save" : "register")}
				</Button>
			}>
			<form
				className="flex flex-col gap-5"
				onSubmit={(event) => {
					event.preventDefault();
					void save();
				}}>
				<Field
					label={t("body")}
					hint={t("bodyHint")}
					isRequired
					error={isTried && !body.trim() ? t("bodyRequired") : undefined}>
					<Textarea
						rows={6}
						maxLength={1000}
						autoFocus
						value={body}
						onChange={(event) => setBody(event.target.value)}
					/>
				</Field>
				<Checkbox label={t("important")} description={t("importantHint")} checked={isPinned} onChange={setIsPinned} />
				<Field label={t("showUntil")}>
					<Select
						value={until}
						onChange={setUntil}
						options={untils.map((day) => ({
							value: day,
							label: t(day === serviceDate ? "onlyDay" : "until", { date: formatDate(day) }),
						}))}
					/>
				</Field>
				{periods.length > 1 && (
					<Field label={t("period")}>
						<Select
							value={periodId}
							onChange={setPeriodId}
							options={[
								{ value: NONE, label: t("allPeriods") },
								...periods.map((period) => ({ value: period.id, label: period.name })),
							]}
						/>
					</Field>
				)}
			</form>
		</Sheet>
	);
}
