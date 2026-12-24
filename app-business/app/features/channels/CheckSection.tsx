import type { ChannelCheck, ChannelConnection, ChannelMismatch } from "@shared/contracts/channels";
import { Link } from "react-router";
import { useT } from "../../lib/i18n";
import { useStore } from "../../lib/store";
import { Badge, Button, Facts, Notice, Section, showToast } from "../../ui";
import { useDateText } from "../guests/format";
import { useSend } from "../guests/request";
import { checkMessages, mismatchMessages } from "./messages";
import { useMoment } from "./useMoment";

/** サイトの予約と台帳の予約の照合。毎時の自動の結果と、残った不一致 */
export function CheckSection({ connection }: { connection: ChannelConnection }) {
	const t = useT(checkMessages);
	const { can } = useStore();
	const at = useMoment();
	const { send, isBusy } = useSend("channels");
	const { lastCheck } = connection;
	const run = async () => {
		const sent = await send("POST", "/channels/site-controller/check");
		if (sent.ok) showToast({ message: t("done") });
	};
	return (
		<Section
			title={t("title")}
			description={t("lead")}
			aside={
				can("reservation:write") && (
					<Button isBusy={isBusy} onClick={() => void run()}>
						{t("run")}
					</Button>
				)
			}>
			{lastCheck === null ? (
				<p className="text-body text-ink-3">{t("notYet")}</p>
			) : (
				<>
					<Facts
						items={[
							{ label: t("checkedAt"), value: at(lastCheck.checkedMs) },
							{ label: t("site"), value: t("count", { n: lastCheck.siteCount }) },
							{ label: t("ledger"), value: t("count", { n: lastCheck.ledgerCount }) },
							...(lastCheck.recovered > 0
								? [{ label: t("recovered"), value: t("recoveredCount", { n: lastCheck.recovered }) }]
								: []),
							...(lastCheck.resent > 0
								? [{ label: t("resent"), value: t("resentCount", { n: lastCheck.resent }) }]
								: []),
						]}
					/>
					{lastCheck.mismatchCount === 0 ? (
						<p className="text-body">
							<Badge tone="ok">{t("same")}</Badge>
						</p>
					) : (
						<Mismatches check={lastCheck} />
					)}
				</>
			)}
		</Section>
	);
}

function Mismatches({ check }: { check: ChannelCheck }) {
	const t = useT(checkMessages);
	return (
		<>
			<Notice tone="danger" title={t("mismatchTitle", { n: check.mismatchCount })}>
				<p>{t("mismatchBody")}</p>
			</Notice>
			<ul className="divide-y divide-line border-y border-line">
				{check.mismatches.map((item) => (
					<MismatchRow key={item.externalId} item={item} />
				))}
			</ul>
			{check.mismatchCount > check.mismatches.length && (
				<p className="text-note text-ink-3">{t("rest", { n: check.mismatchCount - check.mismatches.length })}</p>
			)}
		</>
	);
}

function MismatchRow({ item }: { item: ChannelMismatch }) {
	const t = useT(checkMessages);
	const kind = useT(mismatchMessages);
	const { store } = useStore();
	const at = useMoment();
	const { dateOf } = useDateText();
	return (
		<li className="flex flex-wrap items-center justify-between gap-x-4 gap-y-1 py-2.5">
			<div className="flex min-w-0 flex-col">
				<p className="flex flex-wrap items-baseline gap-x-3 text-body font-semibold">
					<span>{at(item.startMs)}</span>
					<span>{t("party", { n: item.partySize })}</span>
					<span className="text-note font-normal text-ink-3 [overflow-wrap:anywhere]">
						{t("number", { id: item.externalId })}
					</span>
				</p>
				<p className="text-note text-ink-2">{kind(item.kind)}</p>
			</div>
			{item.reservationId && (
				<Link
					to={`/app/${store.id}/reservations/${item.reservationId}?date=${dateOf(item.startMs)}`}
					className="inline-flex min-h-tap items-center text-body font-semibold underline underline-offset-4">
					{t("open")}
				</Link>
			)}
		</li>
	);
}
