import type { LedgerState } from "@shared/domain/ledger/types";
import { Check, Ellipsis } from "lucide-react";
import { useState } from "react";
import { cx } from "../../../lib/cx";
import { useLocale, useT } from "../../../lib/i18n";
import { useStore } from "../../../lib/store";
import { formatDateShort, formatMoment } from "../../../lib/time";
import { useNotes, type NoteItem } from "../../../offline";
import { Badge, Button, type ButtonProps, ConfirmDialog, IconButton, List, Menu, showToast } from "../../../ui";
import { notesMessages } from "./messages";
import { NoteForm } from "./NoteForm";
import { useNoteAuthor } from "./useNoteAuthor";

export function NoteList({
	items,
	date,
	timeZone,
	periods,
}: {
	items: readonly NoteItem[];
	date: string;
	timeZone: string;
	periods: LedgerState["periods"];
}) {
	const t = useT(notesMessages);
	const { can, isSharedDevice } = useStore();
	const notes = useNotes();
	const askAuthor = useNoteAuthor();
	const [editing, setEditing] = useState<NoteItem | null>(null);
	const [removing, setRemoving] = useState<NoteItem | null>(null);
	const remove = async (note: NoteItem) => {
		setRemoving(null);
		if (!(await askAuthor())) return;
		const isSaved = await notes.remove(note.id);
		showToast({ message: t(isSaved ? "removed" : "keptOnDevice") });
	};
	return (
		<>
			<List label={t("title")} testId="notes">
				{items.map((note) => (
					<li
						key={note.id}
						data-testid="note"
						className="grid grid-cols-[minmax(0,1fr)_auto] items-start gap-x-3 gap-y-1 py-3 md:grid-cols-[minmax(0,1fr)_auto_auto]">
						<div>
							{(note.isPinned || note.isUnsent) && (
								<p className="flex gap-2 pb-1">
									{note.isPinned && <Badge tone="warn">{t("pinned")}</Badge>}
									{note.isUnsent && <Badge>{t("unsent")}</Badge>}
								</p>
							)}
							<p className="whitespace-pre-wrap [overflow-wrap:anywhere]">
								{note.body ?? <span className="text-ink-3">{t(isSharedDevice ? "hidden" : "hiddenByRole")}</span>}
							</p>
							<p className="pt-1 text-note text-ink-3">
								<NoteFacts note={note} date={date} timeZone={timeZone} periods={periods} />
							</p>
							<p className="text-note text-ink-3">
								{note.readBy.length > 0
									? t("readBy", { n: note.readBy.length, names: note.readBy.map((one) => one.name).join("・") })
									: t("readByNone")}
							</p>
						</div>
						{/* スマートフォンでは、本文の幅を保つためにボタンを下の段へ送る */}
						<div className="max-md:order-last max-md:col-span-2">
							<ReadButton note={note} />
						</div>
						{can("reservation:write") && note.body !== null && (
							<Menu
								label={t("more")}
								align="end"
								trigger={
									<IconButton label={t("more")}>
										<Ellipsis aria-hidden className="size-5" />
									</IconButton>
								}
								groups={[
									{
										items: [
											{ key: "edit", label: t("edit"), onSelect: () => setEditing(note) },
											{ key: "remove", label: t("remove"), isDanger: true, onSelect: () => setRemoving(note) },
										],
									},
								]}
							/>
						)}
					</li>
				))}
			</List>
			{editing && <NoteForm date={date} periods={periods} note={editing} onClose={() => setEditing(null)} />}
			{removing && (
				<ConfirmDialog
					isOpen
					onClose={() => setRemoving(null)}
					title={t("removeTitle")}
					confirmLabel={t("remove")}
					body={t("removeBody")}
					onConfirm={() => void remove(removing)}
				/>
			)}
		</>
	);
}

/** だれが・いつ・いつまで */
export function NoteFacts({
	note,
	date,
	timeZone,
	periods,
}: {
	note: NoteItem;
	date: string;
	timeZone: string;
	periods: LedgerState["periods"];
}) {
	const t = useT(notesMessages);
	const locale = useLocale();
	// 書いた日時は、営業日ではなく暦の日時で示す（27:34 ではなく翌日の 3:34）
	const at = (ms: number) => formatMoment(ms, date, { timeZone, dayEndHour: 24 }, locale);
	const when = at(note.createdMs);
	const facts = [
		note.authorName ? t("wroteAt", { name: note.authorName, when }) : t("wroteAtUnnamed", { when }),
		note.updatedMs > note.createdMs && t("edited", { when: at(note.updatedMs) }),
		periods.find((period) => period.id === note.servicePeriodId)?.name,
		note.showUntil &&
			note.showUntil !== note.serviceDate &&
			t("shownUntil", { date: formatDateShort(note.showUntil, locale) }),
	];
	return <>{facts.filter(Boolean).join("・")}</>;
}

export function ReadButton({
	note,
	size,
	isInline,
}: {
	note: NoteItem;
	size?: ButtonProps["size"];
	isInline?: boolean;
}) {
	const t = useT(notesMessages);
	const { can } = useStore();
	const notes = useNotes();
	const askAuthor = useNoteAuthor();
	if (note.body === null || !can("guest:read_sensitive")) return null;
	if (note.isReadByMe) {
		return (
			<span className="flex min-h-tap items-center gap-1 text-note font-semibold text-ink-2">
				<Check aria-hidden className="size-4" />
				{t("readByMe")}
			</span>
		);
	}
	const read = async () => {
		const reader = await askAuthor();
		if (reader) await notes.markRead(note.id, reader.name);
	};
	return (
		<Button
			size={size}
			variant={isInline ? "quiet" : undefined}
			className={cx("shrink-0", isInline && "px-2! text-link!")}
			onClick={() => void read()}>
			{t("markRead")}
		</Button>
	);
}
