import type { LedgerState } from "@shared/domain/ledger/types";
import { useState } from "react";
import { useSearchParams } from "react-router";
import { useIsPhone, useLedgerDate } from "../../../features/ledger";
import { cancellationsOf, queueOf } from "../../../features/ledger/waitlist/estimate";
import { waitlistMessages } from "../../../features/ledger/waitlist/messages";
import { WaitlistBoard, type WaitlistKind } from "../../../features/ledger/waitlist/WaitlistBoard";
import { useT } from "../../../lib/i18n";
import { useStore } from "../../../lib/store";
import { navMessages } from "../../../nav/messages";
import { useLedger, useLedgerDay, useNow } from "../../../offline";
import { Button, DateField, ErrorState, Page, SkeletonRows } from "../../../ui";

/** 店頭の順番待ちと、満席の日のキャンセル待ち */
export default function WaitlistScreen() {
	const t = useT(waitlistMessages);
	const nav = useT(navMessages);
	const { store, can } = useStore();
	const { date, today, setDate } = useLedgerDate();
	const isPhone = useIsPhone();
	const ledger = useLedger();
	const { state, error } = useLedgerDay(date);
	const [params, setParams] = useSearchParams();
	const [adding, setAdding] = useState<{ partySize?: number } | null>(addingOf(params.get("add")));
	const isToday = date === today;
	const kind = kindOf(params.get("tab"), state, isToday);
	const canAdd = state && can("reservation:write") && (kind === "cancellation" || isToday);
	return (
		<Page
			title={t("title")}
			// スマートフォンでは、一覧を最初の画面に収めるため説明を省く
			lead={isPhone ? undefined : t("lead")}
			backTo={{ to: `/app/${store.id}/ledger${params.get("date") ? `?date=${date}` : ""}`, label: nav("ledger") }}
			actions={
				canAdd && (
					<Button variant="primary" onClick={() => setAdding({})}>
						{t(kind === "walk_in" ? "add" : "addCancellation")}
					</Button>
				)
			}
			toolbar={
				<div className="-ml-2.5 pb-2">
					<DateField value={date} today={today} onChange={setDate} />
				</div>
			}>
			{state ? (
				<Board
					state={state}
					isToday={isToday}
					kind={kind}
					adding={adding}
					onAdd={setAdding}
					onKindChange={(next) =>
						setParams(
							(current) => {
								current.set("tab", next);
								return current;
							},
							{ replace: true },
						)
					}
				/>
			) : error ? (
				<ErrorState error={error} onRetry={() => void ledger.load(date)} />
			) : (
				<SkeletonRows count={6} />
			)}
		</Page>
	);
}

/** `?add` で登録を開く。`?add=4` なら人数も入れておく（ウォークインの画面で空きが無かったとき） */
function addingOf(value: string | null): { partySize?: number } | null {
	if (value === null) return null;
	const partySize = Number(value);
	return partySize >= 1 ? { partySize } : {};
}

type BoardProps = Omit<Parameters<typeof WaitlistBoard>[0], "nowMs">;
/** 時計は 15 秒ごとに進む。題や日付まで描き直さない */
const Board = (props: BoardProps) => <WaitlistBoard {...props} nowMs={useNow()} />;

/** 開いたときは、待っているお客様が居る方を出す */
function kindOf(tab: string | null, state: LedgerState | null, isToday: boolean): WaitlistKind {
	if (tab === "walk_in" || tab === "cancellation") return tab;
	if (!state) return "walk_in";
	if (queueOf(state).length > 0) return "walk_in";
	return cancellationsOf(state).length > 0 || !isToday ? "cancellation" : "walk_in";
}
