import type { DishCategoryChoice } from "@shared/contracts/menus";
import type { MenuSection } from "@shared/domain/menu";
import { useMemo, useRef, useState } from "react";
import { cx } from "../../../lib/cx";
import { useT } from "../../../lib/i18n";
import { Button, Dialog, Input, showToast } from "../../../ui";
import { CategoryField } from "../CategoryField";
import { PANEL, Panel } from "../Panel";
import { isWaiting, sectionsOf, type DraftRow } from "./draft";
import { readingMessages } from "./messages";
import { ROW_COLUMNS, RowEditor, type RowActions } from "./RowEditor";
import type { Reading } from "./useReading";
import { useSuggestions } from "./useSuggestions";

/** 確認の表。確認が必要な料理を先頭に、残りを見出しごとに表示する。広い画面では、操作中の行の写真を右に表示する */
export function ReviewTable({ reading, registered }: { reading: Reading; registered: readonly MenuSection[] }) {
	const t = useT(readingMessages);
	const { rows, setRows, sources } = reading;
	const [page, setPage] = useState<number | null>(null);
	const [isPhotoOpen, setIsPhotoOpen] = useState(false);
	/** 料理の種類を選択している行 */
	const [picking, setPicking] = useState<DraftRow | null>(null);
	const undecided = rows.filter(({ category }) => category === null);
	const { suggestionOf, isFailed } = useSuggestions(undecided.map(({ name }) => name));
	const suggested = undecided.filter(({ name }) => suggestionOf(name));

	const doubted = rows.filter((row) => row.isDoubted);
	const rest = rows.filter((row) => !row.isDoubted);
	const left = rows.filter(isWaiting).length;
	const groups = [...sectionsOf(rest), null].map((section) => ({
		section,
		rows: rest.filter((row) => (row.section?.trim() || null) === section),
	}));
	const sectionList = [...new Set([...sectionsOf(rows), ...registered.map(({ name }) => name)])];
	const sectionKey = sectionList.join("\n");
	const sections = useMemo(() => sectionKey.split("\n").filter(Boolean), [sectionKey]);

	const photos = new Map(sources.filter(({ kind }) => kind === "photo").map((source) => [source.page, source]));
	const shown = photos.get(page ?? -1) ?? photos.get(doubted[0]?.page) ?? [...photos.values()][0];
	/** このブラウザでは表示できない形式の写真（HEIC など） */
	const [unseen, setUnseen] = useState<string | null>(null);
	const undo = useRef(t("undo"));
	undo.current = t("undo");
	/** 行の描画を省略できるように、操作の関数は同じものを渡し続ける */
	const actions = useMemo<RowActions>(
		() => ({
			change: (next) => setRows((all) => all.map((one) => (one.id === next.id ? next : one))),
			remove: (row) => {
				let index = 0;
				setRows((all) => {
					index = all.findIndex(({ id }) => id === row.id);
					return all.filter(({ id }) => id !== row.id);
				});
				showToast({
					message: t("removed", { name: row.name }),
					action: { label: undo.current, onPress: () => setRows((all) => all.toSpliced(index, 0, row)) },
				});
			},
			pickCategory: setPicking,
			focus: (row) => setPage(row.page),
			showSource: (row) => {
				setPage(row.page);
				setIsPhotoOpen(true);
			},
		}),
		[setRows, t],
	);
	const setCategory = (category: DishCategoryChoice | null) => {
		if (picking) actions.change({ ...picking, category });
		setPicking(null);
	};
	const editor = (row: DraftRow) => (
		<RowEditor
			key={row.id}
			row={row}
			sections={sections}
			suggestion={row.category ? null : suggestionOf(row.name)}
			photoLabel={photos.get(row.page)?.label ?? null}
			actions={actions}
		/>
	);
	const picture =
		shown?.url && shown.url === unseen ? (
			<p className="text-note text-ink-3">{t("photoUnseen")}</p>
		) : shown?.url ? (
			<img
				onError={() => setUnseen(shown.url)}
				src={shown.url}
				alt={shown.label}
				className="max-h-[72dvh] w-full rounded-m bg-surface-2 object-contain"
			/>
		) : (
			<p className="text-note text-ink-3">{t("photoGone")}</p>
		);
	const columns = (
		<div
			aria-hidden
			className={cx("hidden border-b border-line px-[18px] py-2 text-sub text-ink-3 @min-[820px]:grid", ROW_COLUMNS)}>
			<span>{t("columnName")}</span>
			<span>{t("columnCategory")}</span>
			<span>{t("columnSection")}</span>
			<span>{t("columnPrice")}</span>
		</div>
	);
	return (
		<section
			aria-label={t("tableLabel")}
			className={cx("grid items-start gap-4", shown && "xl:grid-cols-[minmax(0,1fr)_minmax(280px,380px)]")}>
			<div className="@container flex min-w-0 flex-col gap-4">
				<div className={cx(PANEL, "flex flex-wrap items-center gap-x-4 gap-y-2 px-[18px] py-3 max-md:px-4")}>
					<div className="flex min-w-[min(100%,18rem)] flex-1 flex-col gap-0.5">
						<p role="status" className="text-body font-semibold">
							{t("categoryStatus", { done: rows.length - undecided.length, left: undecided.length })}
						</p>
						<p className="text-note text-ink-3">{t(isFailed ? "categoryError" : "categoryBody")}</p>
					</div>
					{suggested.length > 0 && (
						<Button
							onClick={() => {
								const chosen = new Map(suggested.map((row) => [row.id, suggestionOf(row.name)]));
								const paint = (categoryOf: (row: DraftRow) => DishCategoryChoice | null) =>
									setRows((all) =>
										all.map((row) => (chosen.has(row.id) ? { ...row, category: categoryOf(row) } : row)),
									);
								paint((row) => chosen.get(row.id) ?? null);
								showToast({
									message: t("confirmedCategories", { n: chosen.size }),
									action: { label: t("undo"), onPress: () => paint(() => null) },
								});
							}}>
							{t("confirmCategories", { n: suggested.length })}
						</Button>
					)}
				</div>
				{doubted.length > 0 && (
					<Panel
						title={t("checkTitle")}
						description={t("checkBody")}
						isFlush
						aside={
							<p role="status" className={cx("text-body font-bold", left > 0 ? "text-warn" : "text-ok")}>
								{left > 0 ? t("checkLeft", { n: left }) : t("checkDone")}
							</p>
						}>
						{columns}
						<ul>{doubted.map(editor)}</ul>
					</Panel>
				)}
				{rest.length > 0 && (
					<Panel title={t("restTitle")} description={t("restBody")} isFlush>
						{columns}
						{groups.map(
							(group) =>
								group.rows.length > 0 && (
									<div key={group.section ?? ""} className="border-t border-line first:border-t-0">
										<div className="bg-surface-2 px-[18px] py-1.5 max-md:px-4">
											{group.section === null ? (
												<h3 className="py-2 text-body font-bold">{t("noSection")}</h3>
											) : (
												<SectionName
													name={group.section}
													onRename={(name) =>
														setRows((all) =>
															all.map((row) =>
																row.section?.trim() === group.section ? { ...row, section: name } : row,
															),
														)
													}
												/>
											)}
										</div>
										<ul>{group.rows.map(editor)}</ul>
									</div>
								),
						)}
					</Panel>
				)}
			</div>
			{shown && (
				<aside aria-label={shown.label} className="max-xl:hidden xl:sticky xl:top-4">
					<Panel title={shown.label}>{picture}</Panel>
				</aside>
			)}
			{shown && (
				<Dialog isOpen={isPhotoOpen} onClose={() => setIsPhotoOpen(false)} title={shown.label}>
					{picture}
				</Dialog>
			)}
			{picking && (
				<Dialog isOpen onClose={() => setPicking(null)} title={t("categoryTitle")}>
					<p className="mb-3 text-body font-bold text-ink">{picking.name}</p>
					<CategoryField
						name={picking.name}
						value={picking.category}
						error={null}
						onChange={setCategory}
						isRequired={false}
					/>
				</Dialog>
			)}
		</section>
	);
}

/** 入力の途中の名前でまとめ直すと、同じ名前になった時点で 2 つの見出しが 1 つになる。欄を離れた時に確定する */
function SectionName({ name, onRename }: { name: string; onRename: (name: string) => void }) {
	const t = useT(readingMessages);
	const [draft, setDraft] = useState(name);
	return (
		<Input
			aria-label={t("sectionName")}
			className="max-w-[320px] font-bold"
			maxLength={100}
			value={draft}
			onChange={(event) => setDraft(event.target.value)}
			onBlur={() => (draft.trim() === "" ? setDraft(name) : draft.trim() !== name && onRename(draft.trim()))}
		/>
	);
}
