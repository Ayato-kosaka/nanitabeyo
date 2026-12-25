import type { LedgerState } from "@shared/domain/ledger/types";
import { Link } from "react-router";
import { useStore } from "../../../lib/store";
import { useT } from "../../../lib/i18n";
import { useIsPhone } from "../../../lib/useMediaQuery";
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
	const isPhone = useIsPhone();
	const notes = unreadOf(items).filter((note) => note.isPinned);
	const note = notes[0];
	if (!note) return null;
	return (
		<div
			data-testid="notes-strip"
			role="status"
			className="no-print flex min-h-12 items-center gap-x-3 border-b border-line bg-warn-tint px-4 py-1 max-md:h-11 max-md:min-h-0 max-md:py-0 max-md:pr-2">
			<p className="shrink-0 text-note font-bold text-warn max-md:sr-only">{t("title")}</p>
			<Link
				to={`/app/${store.id}/notes?date=${date}`}
				className="flex min-h-tap min-w-0 flex-1 items-center text-note font-semibold hover-fine:underline">
				{/* スマートフォンでは台帳の高さを優先して 1 行に省略する。全文は、押して開く連絡事項の画面で読む */}
				<span className="line-clamp-2 max-md:line-clamp-1 max-md:[overflow-wrap:anywhere]">{note.body}</span>
			</Link>
			{notes.length > 1 && (
				<span className="shrink-0 text-note whitespace-nowrap max-md:hidden">
					{t("stripMore", { n: notes.length - 1 })}
				</span>
			)}
			{/* 帯と同じ高さの枠を重ねないよう、スマートフォンでは文字だけの操作にする */}
			<ReadButton note={note} size={isPhone ? "s" : undefined} isInline={isPhone} />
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
							className="flex flex-col gap-1.5 px-[18px] py-3 text-data max-md:px-4">
							<p className="line-clamp-3 [overflow-wrap:anywhere]">
								{note.isPinned && (
									<span className="mr-2 inline-block align-text-bottom">
										<Badge tone="warn">{t("pinned")}</Badge>
									</span>
								)}
								{note.body}
							</p>
							<div className="flex items-center justify-between gap-3">
								<p className="min-w-0 text-sub text-ink-3">
									<NoteFacts note={note} date={state.serviceDate} timeZone={state.timeZone} periods={state.periods} />
								</p>
								{!note.isReadByMe && <ReadButton note={note} size="s" />}
							</div>
						</li>
					))}
				</List>
			)}
		</Section>
	);
}
