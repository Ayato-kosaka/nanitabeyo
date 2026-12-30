import type { Breakdown } from "@shared/contracts/analytics";
import { useT } from "../../lib/i18n";
import { useBreakdownName } from "./BreakdownTable";
import type { Figures } from "./format";
import { analyticsMessages, weekMessages } from "./messages";
import { FACT_STYLES } from "./metrics";
import { Delta, Message, ShareLine, shareOf, TABLE } from "./parts";

/** 予約経路別の来店人数。週間レポートと日報の、右下の面 */
export function ChannelTable({
	rows,
	figures,
	limit = Infinity,
	pastName,
}: {
	rows: readonly Breakdown[];
	figures: Figures;
	/** 並べる行の数。入り切らない経路は «その他» の 1 行に足す */
	limit?: number;
	/** 比べる期間の短い名前。比べないか、記録が無ければ null */
	pastName: string | null;
}) {
	const t = useT(weekMessages);
	const common = useT(analyticsMessages);
	const nameOf = useBreakdownName();
	const sorted = rows
		.map(({ key, current, previous }) => ({ key, people: current.people, past: previous?.people ?? null }))
		.filter(({ people, past }) => people + (past ?? 0) > 0)
		.toSorted((a, b) => b.people - a.people);
	if (sorted.length === 0) return <Message body={common("noRecord")} />;
	const rest = sorted.length > limit ? sorted.splice(limit - 1) : [];
	const shown = sorted.map((row) => ({ ...row, name: nameOf("source", row.key) }));
	if (rest.length > 0) {
		const people = rest.reduce((sum, row) => sum + row.people, 0);
		const past = rest.every((row) => row.past === null) ? null : rest.reduce((sum, row) => sum + (row.past ?? 0), 0);
		shown.push({ key: "others", name: common("others"), people, past });
	}
	const everyone = shown.map(({ people }) => people);
	return (
		<table className={TABLE}>
			<thead>
				<tr>
					<th scope="col">{t("channel")}</th>
					<th scope="col">{common("people")}</th>
					{pastName && <th scope="col">{common("ratio", { name: pastName })}</th>}
				</tr>
			</thead>
			<tbody>
				{shown.map(({ key, name, people, past }) => (
					<tr key={key}>
						<td>
							{name}
							<ShareLine share={shareOf(people, everyone)} />
						</td>
						<td>{figures.text("people", people)}</td>
						{pastName && (
							<td>
								<Delta
									change={figures.change(FACT_STYLES.people, people, past)}
									className="text-note"
								/>
							</td>
						)}
					</tr>
				))}
			</tbody>
		</table>
	);
}
