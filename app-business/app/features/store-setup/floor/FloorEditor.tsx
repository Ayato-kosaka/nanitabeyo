import { Plus, Undo2 } from "lucide-react";
import { useState } from "react";
import type { StoreFloor } from "@shared/contracts/stores";
import { useT } from "../../../lib/i18n";
import { Button, ChipGroup, Field, List, SaveBar, Section, Sheet, Stepper } from "../../../ui";
import { useMediaQuery } from "../../ledger/useMediaQuery";
import { ConflictNotice } from "../ConflictNotice";
import { ImpactSection } from "../impact/ImpactList";
import { floorImpacts } from "../impact/rules";
import { FormError } from "../SettingsPage";
import { useDraft } from "../useDraft";
import { useRevisedSave } from "../useRevisedSave";
import { AddTablesSheet } from "./AddTablesSheet";
import { AreaSheet } from "./AreaSheet";
import { FloorCanvas, type Moved } from "./FloorCanvas";
import { FloorList } from "./FloorList";
import { GroupFields } from "./GroupFields";
import { decorationMessages, floorMessages, issueMessages } from "./messages";
import { floorIssues, moveBox, NEW_AREA, patchTables, toFloorInput } from "./model";
import { SeatTypesSheet } from "./SeatTypesSheet";
import { TableFields } from "./TableFields";

type Open = "add" | "types" | "area" | null;
const UNDO_LIMIT = 50;

/** 卓とフロア。図の上で動かし、右（狭い画面では下から出る面）で名前と人数を直す。まとめて保存する */
export function FloorEditor({ storeId, saved }: { storeId: string; saved: StoreFloor }) {
	const t = useT(floorMessages);
	const issue = useT(issueMessages);
	const decorationName = useT(decorationMessages);
	const form = useDraft(saved);
	const { draft } = form;
	const writer = useRevisedSave<StoreFloor>(storeId, "/floor", form, saved, toFloorInput);
	const isWide = useMediaQuery("(min-width: 64rem)");
	const isPhone = useMediaQuery("(max-width: 47.99rem)");
	const [view, setView] = useState<"map" | "list" | null>(null);
	const [areaId, setAreaId] = useState(saved.areas[0]?.id ?? "");
	const [selectedIds, setSelectedIds] = useState<string[]>([]);
	const [decorationIndex, setDecorationIndex] = useState<number | null>(null);
	const [isPickingMany, setIsPickingMany] = useState(false);
	const [open, setOpen] = useState<Open>(null);
	const [history, setHistory] = useState<StoreFloor[]>([]);
	const [hasTried, setHasTried] = useState(false);

	const area = draft.areas.find((item) => item.id === areaId) ?? draft.areas[0];
	const shownView = view ?? (isPhone ? "list" : "map");
	const issues = floorIssues(draft);
	const impacts = floorImpacts(form.base, draft);
	const visible = draft.tables.filter((table) => table.isActive && (table.areaId ?? draft.areas[0]?.id) === area?.id);
	const hidden = draft.tables.filter((table) => !table.isActive);
	const selected = draft.tables.filter((table) => selectedIds.includes(table.id) && table.isActive);

	const change = (next: StoreFloor) => {
		setHistory((current) => [...current.slice(-UNDO_LIMIT), draft]);
		form.setDraft(next);
	};
	const undo = () => {
		const previous = history.at(-1);
		if (!previous) return;
		setHistory(history.slice(0, -1));
		// 保存を挟んだ後に戻しても、保存した版として送り直せるようにする
		form.setDraft({ ...previous, revision: draft.revision, upcoming: draft.upcoming });
	};
	const clearSelection = () => {
		setSelectedIds([]);
		setDecorationIndex(null);
		setIsPickingMany(false);
	};
	const select = (id: string | null, isAdding: boolean) => {
		setDecorationIndex(null);
		if (id === null) return clearSelection();
		setSelectedIds((current) =>
			isAdding || isPickingMany
				? current.includes(id)
					? current.filter((item) => item !== id)
					: [...current, id]
				: [id],
		);
	};
	const move = ({ tables, decoration }: Moved) => {
		change({
			...draft,
			areas: draft.areas.map((item) =>
				item.id === area!.id && decoration
					? {
							...item,
							decorations: item.decorations.map((row, index) =>
								index === decoration.index ? { ...row, x: decoration.box.x, y: decoration.box.y } : row,
							),
						}
					: item,
			),
			tables: draft.tables.map((table) => {
				const box = tables.get(table.id);
				return box ? { ...table, posX: box.x, posY: box.y } : table;
			}),
		});
	};
	const discard = () => {
		form.accept(saved);
		setHistory([]);
		setHasTried(false);
		clearSelection();
		writer.clearError();
	};
	const save = async () => {
		setHasTried(true);
		if (issues.length > 0) {
			// 直す所のある卓を開いて、欄まで連れていく
			const table = draft.tables.find((item) => item.id === issues[0]!.id);
			if (table) {
				if (table.areaId) setAreaId(table.areaId);
				setSelectedIds([table.id]);
			} else if (draft.seatTypes.some((type) => type.id === issues[0]!.id)) setOpen("types");
			else setOpen("area");
			return;
		}
		if (await writer.save()) {
			setHistory([]);
			setHasTried(false);
		}
	};
	const blocked = writer.error?.code === "RESERVATIONS_AFFECTED" ? (writer.error.details.tables as string[]) : null;
	const errorText = blocked
		? t("conflictTables", {
				names: blocked
					.map((id) => saved.tables.find((table) => table.id === id)?.name)
					.filter(Boolean)
					.join("、"),
			})
		: writer.errorText;

	const decoration = decorationIndex === null ? undefined : area?.decorations[decorationIndex];
	const setDecoration = (patch: { width?: number; height?: number } | null) =>
		change({
			...draft,
			areas: draft.areas.map((item) =>
				item.id === area!.id
					? {
							...item,
							decorations: patch
								? item.decorations.map((row, index) =>
										index === decorationIndex ? { ...row, ...moveBox({ ...row, ...patch }, 0, 0, item) } : row,
									)
								: item.decorations.filter((_, index) => index !== decorationIndex),
						}
					: item,
			),
		});
	const panelTitle =
		selected.length > 1
			? t("selectedMany", { n: selected.length })
			: decoration
				? decorationName(decoration.kind)
				: (selected[0]?.name ?? t("selected"));
	const panel =
		selected.length > 1 ? (
			<GroupFields
				key={selectedIds.join()}
				floor={draft}
				ids={selected.map((table) => table.id)}
				onChange={(next) => {
					change(next);
					clearSelection();
				}}
			/>
		) : selected[0] ? (
			<TableFields floor={draft} table={selected[0]} onChange={change} onClose={clearSelection} />
		) : decoration ? (
			<div className="flex flex-col gap-4">
				<div className="flex flex-wrap gap-3">
					<Field label={t("width")}>
						<Stepper
							min={20}
							max={2000}
							step={10}
							value={decoration.width}
							onChange={(width) => setDecoration({ width })}
						/>
					</Field>
					<Field label={t("height")}>
						<Stepper
							min={10}
							max={2000}
							step={10}
							value={decoration.height}
							onChange={(height) => setDecoration({ height })}
						/>
					</Field>
				</div>
				<Button
					variant="quiet"
					className="self-start text-danger"
					onClick={() => {
						setDecoration(null);
						setDecorationIndex(null);
					}}>
					{t("remove")}
				</Button>
			</div>
		) : null;
	if (!area) return null;
	return (
		<>
			{writer.isConflict && <ConflictNotice onTakeTheirs={discard} onKeepMine={writer.keepMine} />}
			<FormError text={errorText} />
			<div className="flex flex-wrap items-center gap-2 pb-3">
				<ChipGroup
					label={t("areas")}
					value={area.id}
					onChange={(id) => {
						setAreaId(id);
						clearSelection();
					}}
					options={draft.areas.map((item) => ({ value: item.id, label: item.name || "—" }))}
				/>
				<Button variant="quiet" onClick={() => setOpen("area")}>
					{t("editArea")}
				</Button>
				<Button
					variant="quiet"
					icon={<Plus aria-hidden className="size-4" />}
					onClick={() => {
						const id = crypto.randomUUID();
						change({
							...draft,
							areas: [
								...draft.areas,
								{ id, name: t("newArea", { n: draft.areas.length + 1 }), ...NEW_AREA, decorations: [] },
							],
						});
						setAreaId(id);
						setOpen("area");
					}}>
					{t("addArea")}
				</Button>
			</div>
			<div className="flex flex-wrap items-center gap-2 pb-3">
				<ChipGroup
					label={t("view")}
					value={shownView}
					onChange={(next) => {
						setView(next);
						clearSelection();
					}}
					options={[
						{ value: "map", label: t("viewMap") },
						{ value: "list", label: t("viewList") },
					]}
				/>
				<Button icon={<Plus aria-hidden className="size-4" />} onClick={() => setOpen("add")}>
					{t("addTables")}
				</Button>
				<Button onClick={() => setOpen("types")}>{t("seatTypes")}</Button>
				{shownView === "map" && (
					<Button
						aria-pressed={isPickingMany}
						onClick={() => {
							setIsPickingMany(!isPickingMany);
							if (isPickingMany) setSelectedIds([]);
						}}>
						{isPickingMany ? t("pickDone") : t("pickMany")}
					</Button>
				)}
				{history.length > 0 && (
					<Button variant="quiet" icon={<Undo2 aria-hidden className="size-4" />} onClick={undo}>
						{t("undo")}
					</Button>
				)}
			</div>
			<div className="grid gap-x-8 gap-y-6 lg:grid-cols-[minmax(0,1fr)_340px]">
				<div className="flex min-w-0 flex-col gap-2">
					<p className="flex flex-wrap gap-x-3 text-note text-ink-3" aria-live="polite">
						{(isPickingMany || shownView === "map") && <span>{t(isPickingMany ? "pickManyHint" : "dragHint")}</span>}
						<span>
							{t("count", {
								tables: visible.length,
								seats: visible.reduce((sum, table) => sum + table.maxParty, 0),
							})}
						</span>
					</p>
					{shownView === "map" ? (
						<FloorCanvas
							area={area}
							tables={visible}
							groups={draft.groups}
							seatTypes={draft.seatTypes}
							selectedIds={selectedIds}
							selectedDecoration={decorationIndex}
							badIds={new Set(hasTried ? issues.map((item) => item.id) : [])}
							onSelect={select}
							onSelectDecoration={(index) => {
								setSelectedIds([]);
								setDecorationIndex(index);
							}}
							onMove={move}
						/>
					) : (
						<FloorList floor={draft} tables={visible} onSelect={(id) => select(id, false)} />
					)}
					{impacts.length > 0 && <ImpactSection impacts={impacts} className="pt-4 pb-2" />}
					{hidden.length > 0 && (
						<Section title={t("hidden")} className="pt-6">
							<List label={t("hidden")}>
								{hidden.map((table) => (
									<li key={table.id} className="flex items-center justify-between gap-3 py-1.5 pl-3">
										<span className="text-body">{table.name}</span>
										<Button
											onClick={() =>
												change(patchTables(draft, [table.id], { isActive: true, areaId: table.areaId ?? area.id }))
											}>
											{t("restore")}
										</Button>
									</li>
								))}
							</List>
						</Section>
					)}
				</div>
				{isWide && (
					<aside
						aria-label={panelTitle}
						className="lg:sticky lg:top-16 lg:max-h-[calc(100dvh-160px)] lg:self-start lg:overflow-y-auto lg:pr-1">
						{panel ? (
							<Section title={panelTitle}>{panel}</Section>
						) : (
							<p className="text-body text-ink-3">{t("nothingSelected")}</p>
						)}
					</aside>
				)}
			</div>
			{!isWide && (
				<Sheet
					isOpen={panel !== null && !(isPickingMany && selected.length < 2)}
					onClose={clearSelection}
					title={panelTitle}
					isModal={false}
					footer={
						<Button variant="primary" onClick={clearSelection}>
							{t("done")}
						</Button>
					}>
					{panel}
				</Sheet>
			)}
			{open === "add" && draft.seatTypes.length > 0 && (
				<AddTablesSheet
					floor={draft}
					areaId={area.id}
					onClose={() => setOpen(null)}
					onAdd={(next, ids) => {
						change(next);
						setSelectedIds(ids.length === 1 && isWide ? ids : []);
						setOpen(null);
					}}
				/>
			)}
			{open === "types" && <SeatTypesSheet floor={draft} onChange={change} onClose={() => setOpen(null)} />}
			{open === "area" && (
				<AreaSheet
					floor={draft}
					area={area}
					onChange={change}
					onRemoved={() => {
						setOpen(null);
						setAreaId("");
					}}
					onClose={() => setOpen(null)}
				/>
			)}
			<SaveBar
				isDirty={form.isDirty}
				isSaving={writer.isBusy}
				errorCount={hasTried ? issues.length : 0}
				onSave={() => void save()}
				onDiscard={discard}
			/>
			{hasTried && issues[0] && (
				<p className="sr-only top-0" role="alert">
					{issue(issues[0].problem)}
				</p>
			)}
		</>
	);
}
