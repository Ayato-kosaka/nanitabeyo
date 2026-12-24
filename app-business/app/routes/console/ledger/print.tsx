import { Printer } from "lucide-react";
import { useEffect, useState } from "react";
import { useSearchParams } from "react-router";
import { useLedgerDate } from "../../../features/ledger";
import { printMessages } from "../../../features/ledger/print/messages";
import { Paper } from "../../../features/ledger/print/Paper";
import { PAPER_KINDS, type PaperKind } from "../../../features/ledger/print/sheet";
import { useT } from "../../../lib/i18n";
import { useStore } from "../../../lib/store";
import { navMessages } from "../../../nav/messages";
import { useLedger, useLedgerDay, useNotesOfDay, useNow } from "../../../offline";
import { Button, Checkbox, ChipGroup, DateField, ErrorState, Page, SkeletonRows } from "../../../ui";

const ALL = "all";

/** 端末も回線も使えないときのための紙。写しから作るので、切れている間も刷れる */
export default function PrintScreen() {
	const t = useT(printMessages);
	const nav = useT(navMessages);
	const { store, can } = useStore();
	const { date, today, setDate } = useLedgerDate();
	const ledger = useLedger();
	const { state, error } = useLedgerDay(date);
	const { items } = useNotesOfDay(date);
	const nowMs = Math.floor(useNow() / 60_000) * 60_000;
	const [params, setParams] = useSearchParams();
	const wanted = params.get("for");
	const kind: PaperKind = PAPER_KINDS.find((one) => one === wanted) ?? "front";
	const [periodId, setPeriodId] = useState(ALL);
	const [hasPhone, setHasPhone] = useState(true);
	const [hasBlank, setHasBlank] = useState(true);
	useLightWhilePrinting();
	const canSeePhone = can("guest:read_contact");
	const periods = state?.periods ?? [];
	return (
		<Page
			title={t("title")}
			lead={t("lead")}
			backTo={{ to: `/app/${store.id}/ledger?date=${date}`, label: nav("ledger") }}
			actions={
				state && (
					<Button variant="primary" icon={<Printer aria-hidden className="size-4" />} onClick={() => window.print()}>
						{t("print")}
					</Button>
				)
			}
			toolbar={
				<div className="-ml-2.5 pb-2">
					<DateField value={date} today={today} onChange={setDate} />
				</div>
			}>
			{state ? (
				<>
					<div className="no-print flex flex-col gap-3 pb-5">
						<div className="flex flex-wrap items-center gap-x-6 gap-y-3">
							<ChipGroup
								label={t("kind")}
								value={kind}
								onChange={(next) =>
									setParams(
										(current) => {
											current.set("for", next);
											return current;
										},
										{ replace: true },
									)
								}
								options={PAPER_KINDS.map((value) => ({ value, label: t(value) }))}
							/>
							{periods.length > 1 && (
								<ChipGroup
									label={t("period")}
									value={periodId}
									onChange={setPeriodId}
									options={[
										{ value: ALL, label: t("allDay") },
										...periods.map((period) => ({ value: period.id, label: period.name })),
									]}
								/>
							)}
						</div>
						<p className="text-note text-ink-3">{t(`${kind}Note`)}</p>
						<div className="flex flex-wrap gap-x-8">
							{kind === "front" && canSeePhone && (
								<Checkbox label={t("phone")} checked={hasPhone} onChange={setHasPhone} />
							)}
							<Checkbox label={t("blank")} checked={hasBlank} onChange={setHasBlank} />
						</div>
					</div>
					<div className="overflow-x-auto" tabIndex={0} role="region" aria-label={t("preview")}>
						<Paper
							state={state}
							kind={kind}
							periodId={periodId === ALL ? null : periodId}
							notes={kind === "kitchen" ? [] : (items ?? [])}
							nowMs={nowMs}
							storeName={store.name}
							hasPhone={hasPhone && canSeePhone}
							hasBlank={hasBlank}
						/>
					</div>
				</>
			) : error ? (
				<ErrorState error={error} onRetry={() => void ledger.load(date)} />
			) : (
				<SkeletonRows count={10} />
			)}
		</Page>
	);
}

/** 暗い配色のまま刷ると、白い紙に薄い字で出る。刷る間だけ明るい配色にする */
function useLightWhilePrinting(): void {
	useEffect(() => {
		const root = document.documentElement;
		let before: string | undefined;
		const start = () => {
			before = root.dataset.theme;
			root.dataset.theme = "light";
		};
		const end = () => {
			if (before) root.dataset.theme = before;
		};
		addEventListener("beforeprint", start);
		addEventListener("afterprint", end);
		return () => {
			removeEventListener("beforeprint", start);
			removeEventListener("afterprint", end);
		};
	}, []);
}
