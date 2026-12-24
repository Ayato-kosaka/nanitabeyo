import { ArrowDown, ArrowUp, Plus, X } from "lucide-react";
import { SEAT_KINDS, type FloorSeatType, type StoreFloor } from "@shared/contracts/stores";
import { useT } from "../../../lib/i18n";
import { Button, Checkbox, Field, IconButton, Input, Select, Sheet } from "../../../ui";
import { floorMessages, issueMessages, seatKindMessages } from "./messages";
import { floorIssues, isTypeUsed } from "./model";

/** 席の種類（テーブル・個室・禁煙と喫煙）。並びの順に客へ出る */
export function SeatTypesSheet({
	floor,
	onChange,
	onClose,
}: {
	floor: StoreFloor;
	onChange: (floor: StoreFloor) => void;
	onClose: () => void;
}) {
	const t = useT(floorMessages);
	const kindName = useT(seatKindMessages);
	const issue = useT(issueMessages);
	const problems = floorIssues(floor);
	const kinds = SEAT_KINDS.map((kind) => ({ value: kind, label: kindName(kind) }));
	const setTypes = (seatTypes: FloorSeatType[]) => onChange({ ...floor, seatTypes });
	const set = (id: string, patch: Partial<FloorSeatType>) =>
		setTypes(floor.seatTypes.map((type) => (type.id === id ? { ...type, ...patch } : type)));
	const swap = (index: number, to: number) => {
		const next = [...floor.seatTypes];
		[next[index], next[to]] = [next[to]!, next[index]!];
		setTypes(next);
	};
	return (
		<Sheet
			isOpen
			onClose={onClose}
			title={t("seatTypes")}
			description={t("typesLead")}
			footer={
				<Button variant="primary" onClick={onClose}>
					{t("done")}
				</Button>
			}>
			<div className="flex flex-col gap-4">
				{floor.seatTypes.map((type, index) => {
					const problem = problems.find((item) => item.id === type.id);
					const count = floor.tables.filter((table) => table.seatTypeId === type.id && table.isActive).length;
					return (
						<fieldset key={type.id} className="relative flex flex-col gap-3 rounded-m border border-line-strong p-3.5">
							<legend className="sr-only">{type.name}</legend>
							<div className="flex items-start gap-1">
								<Field
									label={t("name")}
									className="flex-1"
									aside={<span className="text-note text-ink-3">{t("typeCount", { n: count })}</span>}
									error={problem ? issue(problem.problem) : null}>
									<Input
										value={type.name}
										maxLength={50}
										onChange={(event) => set(type.id, { name: event.target.value })}
									/>
								</Field>
							</div>
							<Field label={t("typeKind")}>
								<Select value={type.kind} options={kinds} onChange={(kind) => set(type.id, { kind })} />
							</Field>
							<div>
								<Checkbox
									label={t("typeWeb")}
									checked={type.isWebVisible}
									onChange={(isWebVisible) => set(type.id, { isWebVisible })}
								/>
								<Checkbox
									label={t("typeSmoking")}
									checked={type.isSmoking}
									onChange={(isSmoking) => set(type.id, { isSmoking })}
								/>
							</div>
							<div className="flex items-center justify-end gap-1">
								{index > 0 && (
									<IconButton label={t("moveUp", { name: type.name })} onClick={() => swap(index, index - 1)}>
										<ArrowUp aria-hidden className="size-5" />
									</IconButton>
								)}
								{index < floor.seatTypes.length - 1 && (
									<IconButton label={t("moveDown", { name: type.name })} onClick={() => swap(index, index + 1)}>
										<ArrowDown aria-hidden className="size-5" />
									</IconButton>
								)}
								{isTypeUsed(floor, type) ? (
									<span className="pl-2 text-note text-ink-3">{t("typeUsed")}</span>
								) : (
									<IconButton
										label={t("removeType", { name: type.name })}
										onClick={() => setTypes(floor.seatTypes.filter((item) => item.id !== type.id))}>
										<X aria-hidden className="size-5" />
									</IconButton>
								)}
							</div>
						</fieldset>
					);
				})}
				{floor.seatTypes.length < 30 && (
					<Button
						className="self-start"
						icon={<Plus aria-hidden className="size-4" />}
						onClick={() =>
							setTypes([
								...floor.seatTypes,
								{ id: crypto.randomUUID(), name: "", kind: "private_room", isWebVisible: true, isSmoking: false },
							])
						}>
						{t("addType")}
					</Button>
				)}
				<p className="text-note text-ink-3">{t("stroller")}</p>
			</div>
		</Sheet>
	);
}
