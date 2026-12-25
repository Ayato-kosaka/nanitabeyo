import type { LedgerState } from "@shared/domain/ledger/types";
import { Link } from "react-router";
import { useStore } from "../../../lib/store";
import { useT } from "../../../lib/i18n";
import { useNotesOfDay, type NoteItem } from "../../../offline";
import { Badge, List, Section, TextLink } from "../../../ui";
import { notesMessages } from "./messages";
import { NoteFacts, ReadButton } from "./NoteList";

/** まだ確認していないもの。重要なものが先に並んでいる */
const unreadOf = (items: readonly NoteItem[] | null) => (items ?? []).filter((note) => !note.isReadByMe && note.body);

/** 台帳の上に出す 1 行。重要で、まだ確認していない申し送りだけ */
export function NotesStrip({ date }: { date: string }) {
	const t = useT(notesMessages);
	const { store } = useStore();
	const { items } = useNotesOfDay(date);
	const notes = unreadOf(items).filter((note) => note.isPinned);
	const note = notes[0];
	if (!note) return null;
	return (
		<div
			data-testid="notes-strip"
			role="status"
			className="no-print flex min-h-12 items-center gap-x-3 border-b border-line bg-warn-tint px-4 py-1">
			<p className="shrink-0 text-note font-bold text-warn max-md:sr-only">{t("title")}</p>
			<Link
				to={`/app/${store.id}/notes?date=${date}`}
				className="flex min-h-tap min-w-0 flex-1 items-center text-note font-semibold hover-fine:underline">
				{/* 読まずに確認済みにしないよう、幅の狭い画面では行を増やして最後まで表示する */}
				<span className="line-clamp-2 max-md:line-clamp-6">{note.body}</span>
			</Link>
			{notes.length > 1 && (
				<span className="shrink-0 text-note whitespace-nowrap max-md:hidden">
					{t("stripMore", { n: notes.length - 1 })}
				</span>
			)}
			<ReadButton note={note} />
		</div>
	);
}

const SHOWN = 3;

/** ホームに出す申し送り。無い日は見出しごと出さない */
export function NotesSection({ state }: { state: LedgerState }) {
	const t = useT(notesMessages);
	const { store, isSharedDevice } = useStore();
	const { items } = useNotesOfDay(state.serviceDate);
	const notes = items ?? [];
	if (notes.length === 0) return null;
	return (
		<Section
			className="flex-1"
			title={t("title")}
			aside={
				<TextLink to={`/app/${store.id}/notes?date=${state.serviceDate}`}>
					{notes.length > SHOWN ? t("stripMore", { n: notes.length - SHOWN }) : t("openAll")}
				</TextLink>
			}>
			{notes.every((note) => note.body === null) ? (
				<p className="px-[18px] py-3 text-data text-ink-3 max-md:px-4">
					{t(isSharedDevice ? "hidden" : "hiddenByRole")}
				</p>
			) : (
				<List label={t("title")}>
					{notes.slice(0, SHOWN).map((note) => (
						<li
							key={note.id}
							data-testid="home-note"
							className="flex flex-wrap items-center gap-x-3 gap-y-1 px-[18px] py-2.5 text-data max-md:px-4">
							<div className="min-w-[min(100%,15rem)] flex-1">
								<p className="line-clamp-3 [overflow-wrap:anywhere]">
									{note.isPinned && (
										<span className="mr-2 inline-block align-text-bottom">
											<Badge tone="warn">{t("pinned")}</Badge>
										</span>
									)}
									{note.body}
								</p>
								<p className="text-note text-ink-3">
									<NoteFacts note={note} date={state.serviceDate} timeZone={state.timeZone} periods={state.periods} />
								</p>
							</div>
							{!note.isReadByMe && <ReadButton note={note} />}
						</li>
					))}
				</List>
			)}
		</Section>
	);
}
