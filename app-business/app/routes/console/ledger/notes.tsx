import { Plus } from "lucide-react";
import { useState } from "react";
import { useSearchParams } from "react-router";
import { useIsPhone, useLedgerDate } from "../../../features/ledger";
import { notesMessages } from "../../../features/ledger/notes/messages";
import { NoteForm } from "../../../features/ledger/notes/NoteForm";
import { NoteList } from "../../../features/ledger/notes/NoteList";
import { useT } from "../../../lib/i18n";
import { useStore } from "../../../lib/store";
import { navMessages } from "../../../nav/messages";
import { useLedgerDay, useNotes, useNotesOfDay } from "../../../offline";
import { Button, DateField, EmptyState, ErrorState, Notice, Page, SkeletonRows } from "../../../ui";

export default function NotesScreen() {
	const t = useT(notesMessages);
	const nav = useT(navMessages);
	const { store, can } = useStore();
	const [params, setParams] = useSearchParams();
	const { date, today, setDate } = useLedgerDate();
	const isPhone = useIsPhone();
	const notes = useNotes();
	const { items, error } = useNotesOfDay(date);
	const { state } = useLedgerDay(date);
	const [isAdding, setIsAdding] = useState(params.has("add"));
	const canWrite = can("reservation:write");
	const shop = { timeZone: store.timeZone, dayEndHour: state?.settings.dayEndHour ?? 29 };
	const periods = state?.periods ?? [];
	const close = () => {
		setIsAdding(false);
		if (!params.has("add")) return;
		params.delete("add");
		setParams(params, { replace: true });
	};
	return (
		<Page
			title={t("title")}
			// スマートフォンでは、一覧を最初の画面に収めるため説明を省く
			lead={isPhone ? undefined : t("lead")}
			width="form"
			backTo={{ to: `/app/${store.id}/ledger?date=${date}`, label: nav("ledger") }}
			actions={
				canWrite && (
					<Button
						variant="primary"
						onClick={() => setIsAdding(true)}
						icon={<Plus aria-hidden className="size-4" strokeWidth={2.5} />}>
						{t("add")}
					</Button>
				)
			}
			toolbar={
				<div className="-ml-2.5 pb-2">
					<DateField value={date} today={today} onChange={setDate} />
				</div>
			}>
			{items && error && (
				<div className="pb-4">
					<Notice>{t("stale")}</Notice>
				</div>
			)}
			{!items && error ? (
				<ErrorState error={error} onRetry={() => void notes.load(date)} />
			) : !items ? (
				<SkeletonRows count={4} />
			) : items.length === 0 ? (
				<EmptyState title={t("none")} body={t("noneBody")} />
			) : (
				<NoteList items={items} date={date} shop={shop} periods={periods} />
			)}
			{isAdding && <NoteForm date={date} periods={periods} onClose={close} />}
		</Page>
	);
}
