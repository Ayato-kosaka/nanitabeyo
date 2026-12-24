import { useState } from "react";
import type { FloorTable, StoreFloor } from "@shared/contracts/stores";
import { useT } from "../../../lib/i18n";
import { Button, ChipGroup, Field, FormStack, Input, Select, Sheet, Stepper } from "../../../ui";
import { floorMessages } from "./messages";
import { addTables } from "./model";

const PREFIX: Partial<Record<StoreFloor["seatTypes"][number]["kind"], string>> = {
	table: "T",
	counter: "カウンター",
	private_room: "個室",
	semi_private: "半個室",
	terrace: "テラス",
	tatami: "座敷",
	sofa: "S",
};

/** «4 名卓を 5 つ» をまとめて足す。空いている所へ、重ならないように置く */
export function AddTablesSheet({
	floor,
	areaId,
	onAdd,
	onClose,
}: {
	floor: StoreFloor;
	areaId: string;
	onAdd: (floor: StoreFloor, ids: string[]) => void;
	onClose: () => void;
}) {
	const t = useT(floorMessages);
	const [type, setType] = useState(floor.seatTypes[0]!);
	const [count, setCount] = useState(1);
	const [minParty, setMinParty] = useState(1);
	const [maxParty, setMaxParty] = useState(4);
	const [shape, setShape] = useState<FloorTable["shape"]>(type.kind === "counter" ? "counter" : "rect");
	const [prefix, setPrefix] = useState(PREFIX[type.kind] ?? "T");
	const submit = () => {
		const added = addTables(floor, areaId, {
			count,
			prefix: prefix.trim(),
			seatTypeId: type.id,
			minParty: Math.min(minParty, maxParty),
			maxParty,
			shape,
		});
		onAdd(added.floor, added.ids);
	};
	return (
		<Sheet
			isOpen
			onClose={onClose}
			title={t("addTables")}
			footer={
				<Button variant="primary" onClick={submit}>
					{t("add", { n: count })}
				</Button>
			}>
			<FormStack>
				<Field label={t("seatType")}>
					<Select
						value={type.id}
						onChange={(id) => {
							const next = floor.seatTypes.find((item) => item.id === id)!;
							setType(next);
							setPrefix(PREFIX[next.kind] ?? "T");
							setShape(next.kind === "counter" ? "counter" : "rect");
							if (next.kind === "counter") setMaxParty(8);
						}}
						options={floor.seatTypes.map((item) => ({ value: item.id, label: item.name }))}
					/>
				</Field>
				<Field label={t("howMany")}>
					<Stepper min={1} max={50} unit={t("units")} value={count} onChange={setCount} />
				</Field>
				<Field label={t("party")}>
					<div className="flex flex-wrap items-center gap-2">
						<Stepper
							label={t("minParty")}
							min={1}
							max={maxParty}
							unit={t("people")}
							value={minParty}
							onChange={setMinParty}
						/>
						<span aria-hidden>〜</span>
						<Stepper
							label={t("maxParty")}
							min={1}
							max={500}
							unit={t("people")}
							value={maxParty}
							onChange={setMaxParty}
						/>
					</div>
				</Field>
				<Field label={t("shape")}>
					<ChipGroup
						label={t("shape")}
						value={shape}
						onChange={setShape}
						options={[
							{ value: "rect", label: t("rect") },
							{ value: "round", label: t("round") },
							{ value: "counter", label: t("counter") },
						]}
					/>
				</Field>
				<Field label={t("prefix")} hint={t("prefixHint")} className="max-w-60">
					<Input value={prefix} maxLength={12} onChange={(event) => setPrefix(event.target.value)} />
				</Field>
			</FormStack>
		</Sheet>
	);
}
