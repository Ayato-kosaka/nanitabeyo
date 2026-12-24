import { useState } from "react";
import type { StoreFloor } from "@shared/contracts/stores";
import { useT } from "../../../lib/i18n";
import { Button, Field, FormStack, Stepper } from "../../../ui";
import { floorMessages } from "./messages";
import { setGroup } from "./model";

/** 選んだ 2 つ以上の卓を «つなげて使う組» にする */
export function GroupFields({
	floor,
	ids,
	onChange,
}: {
	floor: StoreFloor;
	ids: readonly string[];
	onChange: (floor: StoreFloor) => void;
}) {
	const t = useT(floorMessages);
	const tables = floor.tables.filter((table) => ids.includes(table.id));
	const existing = floor.groups.find(
		(group) => group.tableIds.length === ids.length && group.tableIds.every((id) => ids.includes(id)),
	);
	const biggest = Math.max(...tables.map((table) => table.maxParty));
	const total = tables.reduce((sum, table) => sum + table.maxParty, 0);
	const [minParty, setMinParty] = useState(existing?.minParty ?? biggest + 1);
	const [maxParty, setMaxParty] = useState(existing?.maxParty ?? total);
	return (
		<FormStack>
			<p className="text-body font-semibold">{tables.map((table) => table.name).join("＋")}</p>
			<Field label={t("party")} hint={t("groupsHint")}>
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
						min={minParty}
						max={500}
						unit={t("people")}
						value={maxParty}
						onChange={setMaxParty}
					/>
				</div>
			</Field>
			<Button className="self-start" onClick={() => onChange(setGroup(floor, ids, { minParty, maxParty }))}>
				{existing ? t("updateGroup") : t("makeGroup", { n: ids.length })}
			</Button>
		</FormStack>
	);
}
