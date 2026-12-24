import type { FloorTable, StoreFloor } from "@shared/contracts/stores";
import { useT } from "../../../lib/i18n";
import { Badge, List, ListRow } from "../../../ui";
import { floorMessages, issueMessages } from "./messages";
import { floorIssues } from "./model";

/** 図を使わずに直す一覧。スマホではこちらを先に出す */
export function FloorList({
	floor,
	tables,
	onSelect,
}: {
	floor: StoreFloor;
	tables: readonly FloorTable[];
	onSelect: (id: string) => void;
}) {
	const t = useT(floorMessages);
	const issue = useT(issueMessages);
	const issues = floorIssues(floor);
	return (
		<List label={t("viewList")}>
			{tables.map((table) => {
				const type = floor.seatTypes.find((item) => item.id === table.seatTypeId);
				const problem = issues.find((item) => item.id === table.id);
				const groups = floor.groups.filter((group) => group.tableIds.includes(table.id)).length;
				return (
					<ListRow
						key={table.id}
						onClick={() => onSelect(table.id)}
						title={table.name || "—"}
						description={
							problem ? (
								<span className="font-semibold text-danger">{issue(problem.problem)}</span>
							) : (
								[
									`${table.minParty}〜${table.maxParty}${t("people")}`,
									type?.name,
									type?.isSmoking && t("typeSmoking"),
									groups > 0 && t("groupCount", { n: groups }),
								]
									.filter(Boolean)
									.join("・")
							)
						}
						trailing={!table.isWebSellable && <Badge>台帳だけ</Badge>}
					/>
				);
			})}
		</List>
	);
}
