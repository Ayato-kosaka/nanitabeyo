import type { FloorTable, StoreFloor } from "@shared/contracts/stores";
import { useT } from "../../../lib/i18n";
import { Button, Checkbox, ChipGroup, Field, FormStack, Input, Select, Stepper } from "../../../ui";
import { floorMessages, issueMessages } from "./messages";
import { boxOf, floorIssues, moveBox, patchTables, removeTables } from "./model";

const ORDERS = { first: 50, normal: 100, last: 300 } as const;

/** 選んだ 1 卓の中身。直すとすぐ図に出る（保存は画面の下の帯で） */
export function TableFields({
	floor,
	table,
	onChange,
	onClose,
}: {
	floor: StoreFloor;
	table: FloorTable;
	onChange: (floor: StoreFloor) => void;
	/** 卓を消した・使わないにした後 */
	onClose: () => void;
}) {
	const t = useT(floorMessages);
	const issue = useT(issueMessages);
	const set = (patch: Partial<FloorTable>) => onChange(patchTables(floor, [table.id], patch));
	const area = floor.areas.find((item) => item.id === table.areaId);
	const problems = floorIssues(floor).filter((item) => item.id === table.id);
	const nameProblem = problems.find((item) => item.problem !== "party_order");
	const partyProblem = problems.find((item) => item.problem === "party_order");
	const upcoming = floor.upcoming[table.id] ?? 0;
	const reason = upcoming > 0 ? t("hasReservations", { n: upcoming }) : null;
	const resize = (patch: { width?: number; height?: number }) => {
		const next = { ...boxOf(table), ...patch };
		const box = area ? moveBox(next, 0, 0, area) : next;
		set({ width: box.width, height: box.height, posX: box.x, posY: box.y });
	};
	const order = table.priority < 100 ? "first" : table.priority > 100 ? "last" : "normal";
	return (
		<FormStack>
			<Field label={t("name")} error={nameProblem ? issue(nameProblem.problem) : null}>
				<Input value={table.name} maxLength={20} onChange={(event) => set({ name: event.target.value })} />
			</Field>
			<Field label={t("party")} error={partyProblem ? issue(partyProblem.problem) : null}>
				<div className="flex flex-wrap items-center gap-2">
					<Stepper
						label={t("minParty")}
						min={1}
						max={500}
						unit={t("people")}
						value={table.minParty}
						onChange={(minParty) => set({ minParty })}
					/>
					<span aria-hidden>〜</span>
					<Stepper
						label={t("maxParty")}
						min={1}
						max={500}
						unit={t("people")}
						value={table.maxParty}
						onChange={(maxParty) => set({ maxParty })}
					/>
				</div>
			</Field>
			<Field label={t("seatType")}>
				<Select
					value={table.seatTypeId}
					onChange={(seatTypeId) => set({ seatTypeId })}
					options={floor.seatTypes.map((type) => ({ value: type.id, label: type.name }))}
				/>
			</Field>
			{floor.areas.length > 1 && (
				<Field label={t("area")}>
					<Select
						value={table.areaId}
						onChange={(areaId) => {
							const target = floor.areas.find((item) => item.id === areaId)!;
							const box = moveBox(boxOf(table), 0, 0, target);
							set({ areaId, posX: box.x, posY: box.y });
						}}
						options={floor.areas.map((item) => ({ value: item.id, label: item.name }))}
					/>
				</Field>
			)}
			<Field label={t("order")}>
				<ChipGroup
					label={t("order")}
					value={order}
					onChange={(value) => set({ priority: ORDERS[value] })}
					options={[
						{ value: "first", label: t("first") },
						{ value: "normal", label: t("normal") },
						{ value: "last", label: t("last") },
					]}
				/>
			</Field>
			<div>
				<Checkbox label={t("web")} checked={table.isWebSellable} onChange={(isWebSellable) => set({ isWebSellable })} />
				<Checkbox
					label={t("shared")}
					description={t("sharedHint")}
					checked={table.isShared}
					onChange={(isShared) => set({ isShared })}
				/>
			</div>
			<Field label={t("shape")}>
				<ChipGroup
					label={t("shape")}
					value={table.shape}
					onChange={(shape) => set({ shape })}
					options={[
						{ value: "rect", label: t("rect") },
						{ value: "round", label: t("round") },
						{ value: "counter", label: t("counter") },
					]}
				/>
			</Field>
			<div className="flex flex-wrap gap-3">
				<Field label={t("width")}>
					<Stepper min={50} max={1000} step={10} value={table.width} onChange={(width) => resize({ width })} />
				</Field>
				<Field label={t("height")}>
					<Stepper min={50} max={1000} step={10} value={table.height} onChange={(height) => resize({ height })} />
				</Field>
			</div>
			<Field label={t("rotation")} className="max-w-40">
				<Select
					value={String(table.rotation)}
					onChange={(value) => set({ rotation: Number(value) })}
					options={[...new Set([0, 45, 90, 135, table.rotation])]
						.sort((a, b) => a - b)
						.map((n) => ({ value: String(n), label: t("degrees", { n }) }))}
				/>
			</Field>
			<GroupsOf floor={floor} table={table} onChange={onChange} />
			<div className="flex flex-col gap-1.5">
				<div className="flex flex-wrap items-start gap-2">
					<Button
						disabledReason={reason}
						onClick={() => {
							set({ isActive: false });
							onClose();
						}}>
						{t("hide")}
					</Button>
					{!reason && (
						<Button
							variant="quiet"
							className="text-danger"
							onClick={() => {
								onChange(removeTables(floor, [table.id]));
								onClose();
							}}>
							{t("remove")}
						</Button>
					)}
				</div>
				{!reason && <p className="text-note text-ink-3">{t("removeHint")}</p>}
			</div>
		</FormStack>
	);
}

function GroupsOf({
	floor,
	table,
	onChange,
}: {
	floor: StoreFloor;
	table: FloorTable;
	onChange: (floor: StoreFloor) => void;
}) {
	const t = useT(floorMessages);
	const groups = floor.groups.filter((group) => group.tableIds.includes(table.id));
	const namesOf = (ids: readonly string[]) =>
		ids.map((id) => floor.tables.find((item) => item.id === id)?.name).join("＋");
	return (
		<Field label={t("groups")}>
			{groups.length === 0 ? (
				<p className="text-note text-ink-3">{t("noGroups")}</p>
			) : (
				<ul className="divide-y divide-line border-y border-line">
					{groups.map((group) => {
						const names = namesOf(group.tableIds);
						return (
							<li key={group.id} className="flex items-center justify-between gap-2 py-1">
								<span className="text-body">{t("groupLine", { names, min: group.minParty, max: group.maxParty })}</span>
								<Button
									variant="quiet"
									aria-label={t("removeGroup", { names })}
									onClick={() => onChange({ ...floor, groups: floor.groups.filter((item) => item.id !== group.id) })}>
									{t("ungroup")}
								</Button>
							</li>
						);
					})}
				</ul>
			)}
		</Field>
	);
}
