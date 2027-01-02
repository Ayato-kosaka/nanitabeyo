import type { InboxEntry, InboxReservation } from "@shared/contracts/inbox";
import { useState } from "react";
import { useLocale, useT } from "../../lib/i18n";
import { useStore } from "../../lib/store";
import { formatDateShort, formatTime, joinDateTime } from "../../lib/time";
import { Button, Dialog, RadioList, showToast } from "../../ui";
import { sourceMessages } from "../ledger";
import { useSend } from "../guests/request";
import { inboxMessages } from "./messages";

/** お客様が確認ページのリンクを持っている入口。こちらを残すと、お客様が自分で変更・取消できるままになる */
const HAS_LINK: ReadonlySet<InboxReservation["source"]> = new Set([
	"store_page",
	"store_site",
	"ai_chat",
	"site_controller",
]);

/** 二重に入った予約を 1 件にする。取り消しを伴うので、どちらを残すかを必ず見せてから */
export function MergeDialog({ entry, onClose }: { entry: InboxEntry; onClose: () => void }) {
	const t = useT(inboxMessages);
	const source = useT(sourceMessages);
	const locale = useLocale();
	const { store } = useStore();
	const { send, isBusy } = useSend("inbox");
	const rows = [entry.reservation, ...entry.others].filter((row): row is InboxReservation => row !== null).slice(0, 2);
	const [keepId, setKeepId] = useState(() => (rows.find((row) => HAS_LINK.has(row.source)) ?? rows[0])?.id ?? "");
	const [requestId] = useState(() => crypto.randomUUID());
	const submit = async () => {
		const dropId = rows.find((row) => row.id !== keepId)?.id;
		if (!dropId) return;
		const sent = await send("POST", `/inbox/${entry.id}/merge`, { keepId, dropId, requestId });
		if (sent.ok) {
			showToast({ message: t("merged") });
			onClose();
		}
	};
	return (
		<Dialog
			isOpen
			onClose={onClose}
			title={t("mergeTitle")}
			footer={
				<Button variant="primary" isBusy={isBusy} onClick={() => void submit()}>
					{t("mergeSubmit")}
				</Button>
			}>
			<RadioList
				label={t("mergeKeep")}
				value={keepId}
				onChange={setKeepId}
				options={rows.map((row) => ({
					value: row.id,
					label: `${joinDateTime(formatDateShort(row.serviceDate, locale), formatTime(row.startMs, store.timeZone, store.dayEndHour))} ${t("party", { n: row.partySize })}`,
					description: [
						row.sourceMedia ?? source(row.source),
						t("code", { code: row.code }),
						HAS_LINK.has(row.source) && t("mergeKeepWeb"),
					]
						.filter(Boolean)
						.join(" / "),
				}))}
			/>
			<p className="text-body text-ink-2">{t("mergeBody")}</p>
		</Dialog>
	);
}
