import type { BroadcastDraft, BroadcastList } from "@shared/contracts/messaging";
import { Plus } from "lucide-react";
import { useNavigate, useSearchParams } from "react-router";
import { useT } from "../../lib/i18n";
import { useStore } from "../../lib/store";
import { formatTime } from "../../lib/time";
import { Button, EmptyState, ErrorState, Notice, SkeletonRows, Table } from "../../ui";
import { useDateText } from "../guests/format";
import { useRead } from "../guests/request";
import { BroadcastEditor } from "./BroadcastEditor";
import { audienceMessages, broadcastMessages } from "./messages";

/** お知らせの一斉送信。いまは下書きと送信先の人数まで（送る操作は出さない） */
export function BroadcastTab() {
	const t = useT(broadcastMessages);
	const audience = useT(audienceMessages);
	const { store } = useStore();
	const { ofMs } = useDateText();
	const navigate = useNavigate();
	const [params] = useSearchParams();
	const openId = params.get("draft");
	const query = useRead<BroadcastList>("messages", "/messages/broadcasts");
	const open = (id: string | null) => void navigate(`?show=broadcast${id ? `&draft=${id}` : ""}`);
	if (!query.data) {
		return query.isError ? <ErrorState error={query.error} onRetry={() => void query.refetch()} /> : <SkeletonRows />;
	}
	const list = query.data;
	return (
		<div className="flex flex-col gap-5">
			{!list.isSendable && (
				<Notice title={t("notYetTitle")}>
					<p>{t("notYetBody")}</p>
				</Notice>
			)}
			{openId ? (
				<BroadcastEditor
					key={openId}
					id={openId}
					list={list}
					saved={list.items.find(({ id }) => id === openId) ?? null}
					onClose={() => open(null)}
				/>
			) : (
				<>
					<div className="flex flex-wrap items-center justify-between gap-3">
						<p className="max-w-[45em] text-body text-ink-2">{t("lead")}</p>
						<Button icon={<Plus aria-hidden className="size-5" />} onClick={() => open(crypto.randomUUID())}>
							{t("create")}
						</Button>
					</div>
					{list.items.length === 0 ? (
						<EmptyState title={t("empty")} body={t("emptyBody")} />
					) : (
						<Table<BroadcastDraft>
							caption={t("drafts")}
							rows={list.items}
							rowKey={(row) => row.id}
							rowLabel={(row) => row.subject}
							onRowClick={(row) => open(row.id)}
							columns={[
								{
									key: "subject",
									header: t("subject"),
									isTitle: true,
									cell: (row) => <span className="[overflow-wrap:anywhere]">{row.subject}</span>,
								},
								{
									key: "audience",
									header: t("audience"),
									width: "220px",
									cell: (row) => (row.tag === null ? audience(row.audience) : t("tagOf", { tag: row.tag })),
								},
								{
									key: "saved",
									header: t("savedAt"),
									width: "180px",
									cell: (row) =>
										`${ofMs(row.savedMs, true)} ${formatTime(row.savedMs, store.timeZone, store.dayEndHour)}`,
								},
							]}
						/>
					)}
				</>
			)}
		</div>
	);
}
