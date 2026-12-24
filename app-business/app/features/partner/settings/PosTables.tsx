import type { PosConnectionOverview, PosTableMapping } from "@shared/contracts/posConnection";
import { useT } from "../../../lib/i18n";
import { Notice, Section, Select, showToast, Table } from "../../../ui";
import { posMessages } from "./messages";
import { POS_PATH, usePosSend } from "./usePos";

/** 選ばなかったこと。空の文字は選択肢に使えない */
const NONE = "none";

/** レジの卓と台帳の卓の対応。名前が同じ卓は自動で決まるので、直すのは違う卓だけ */
export function PosTables({
	mappings,
	tables,
}: {
	mappings: readonly PosTableMapping[];
	tables: PosConnectionOverview["tables"];
}) {
	const t = useT(posMessages);
	const { send } = usePosSend();
	const unmapped = mappings.filter((row) => row.tableId === null && row.mappedBy === "auto").length;
	// 卓が多い店舗でも、選ぶ必要がある卓が最初に見えるようにする
	const rows = mappings.toSorted((a, b) => Number(a.tableId !== null) - Number(b.tableId !== null));
	const options = [
		{ value: NONE, label: t("noTable") },
		...tables.map(({ id, name, area }) => ({ value: id, label: area ? `${name}（${area}）` : name })),
	];
	const map = async (row: PosTableMapping, tableId: string) => {
		const sent = await send("PUT", `${POS_PATH}/mappings/${row.id}`, { tableId: tableId === NONE ? null : tableId });
		if (sent.ok) showToast({ message: t("mapped") });
	};
	return (
		<Section title={t("tables")} description={t("tablesLead")}>
			{unmapped > 0 && (
				<Notice tone="warn">
					<p>{t("unmapped", { n: unmapped })}</p>
				</Notice>
			)}
			<Table<PosTableMapping>
				caption={t("tables")}
				rows={rows}
				rowKey={(row) => row.id}
				empty={<p className="text-body text-ink-3">{t("noTables")}</p>}
				columns={[
					{
						key: "pos",
						header: t("posTable"),
						isTitle: true,
						cell: (row) => <span className="break-words">{row.posName ?? row.posTableId}</span>,
					},
					{
						key: "ledger",
						header: t("ledgerTable"),
						cell: (row) => (
							<Select
								aria-label={`${row.posName ?? row.posTableId} ${t("ledgerTable")}`}
								options={options}
								value={row.tableId ?? NONE}
								onChange={(value) => void map(row, value)}
							/>
						),
					},
				]}
			/>
		</Section>
	);
}
