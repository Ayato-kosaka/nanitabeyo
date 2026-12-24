import { useState } from "react";
import { useNavigate } from "react-router";
import type { StoreSummary, StoreToday } from "@shared/contracts/identity";
import { useStoresToday } from "../../../features/org/api";
import { companyMessages } from "../../../features/org/companyMessages";
import { orgMessages } from "../../../features/org/messages";
import { OrgPage, type Organization } from "../../../features/org/OrgPage";
import { StoreCopySheet } from "../../../features/org/StoreCopySheet";
import { useTodayText } from "../../../features/org/today";
import { useT } from "../../../lib/i18n";
import { Badge, Button, EmptyState, ErrorState, LinkButton, SkeletonRows, Table } from "../../../ui";

/** 全店の今日を 1 枚で。押すと、その店の台帳へ行く */
export default function OrgStoresScreen() {
	const t = useT(orgMessages);
	const company = useT(companyMessages);
	const [isCopying, setIsCopying] = useState(false);
	return (
		<OrgPage
			title={t("storesTitle")}
			lead={t("storesLead")}
			permission="store:create"
			actions={({ stores }) =>
				stores.length > 0 && (
					<>
						{copyable(stores).length > 1 && <Button onClick={() => setIsCopying(true)}>{company("copyOpen")}</Button>}
						<LinkButton variant="primary" to="/app/start">
							{t("addStore")}
						</LinkButton>
					</>
				)
			}>
			{(organization) => (
				<>
					<Stores organization={organization} />
					{isCopying && (
						<StoreCopySheet
							organizationId={organization.id}
							stores={copyable(organization.stores)}
							onClose={() => setIsCopying(false)}
						/>
					)}
				</>
			)}
		</OrgPage>
	);
}

/** 閉店した店舗の設定は、使うことも置き換えることもない */
const copyable = (stores: readonly StoreSummary[]) => stores.filter((store) => store.status !== "closed");

type Row = { store: StoreSummary; today: StoreToday | undefined };

function Stores({ organization: { stores } }: { organization: Organization }) {
	const t = useT(orgMessages);
	const text = useTodayText();
	const navigate = useNavigate();
	const today = useStoresToday();
	if (stores.length === 0) {
		return (
			<EmptyState
				title={t("noStores")}
				body={t("noStoresBody")}
				action={
					<LinkButton variant="primary" to="/app/start">
						{t("addStore")}
					</LinkButton>
				}
			/>
		);
	}
	if (today.isPending) return <SkeletonRows />;
	if (!today.data) return <ErrorState error={today.error} onRetry={() => void today.refetch()} />;
	const rows: Row[] = stores.map((store) => ({ store, today: today.data.find((row) => row.storeId === store.id) }));
	return (
		<Table<Row>
			caption={t("storesTitle")}
			rows={rows}
			rowKey={({ store }) => store.id}
			rowLabel={({ store }) => t("openStore", { name: store.name })}
			onRowClick={({ store }) => void navigate(`/app/${store.id}/ledger`)}
			columns={[
				{
					key: "store",
					header: t("colStore"),
					isTitle: true,
					width: "32%",
					cell: ({ store }) => (
						<span className="flex flex-wrap items-center gap-x-2 gap-y-1">
							{store.name}
							{store.status !== "active" && (
								<Badge tone={store.status === "unverified" ? "warn" : "neutral"}>{t(store.status)}</Badge>
							)}
						</span>
					),
				},
				{ key: "today", header: t("colToday"), cell: ({ today: row }) => (row ? text.guests(row) : t("noToday")) },
				{
					key: "upcoming",
					header: t("colUpcoming"),
					cell: ({ today: row }) => row && t("groups", { n: row.upcomingCount }),
				},
				{
					key: "attention",
					header: t("colAttention"),
					cell: ({ today: row }) => {
						const items = row ? text.attention(row) : [];
						if (items.length === 0) return <span className="text-ink-3">{t("nothing")}</span>;
						return (
							<span className="flex flex-col font-semibold text-warn">
								{items.map((item) => (
									<span key={item}>{item}</span>
								))}
							</span>
						);
					},
				},
				{
					key: "web",
					header: t("colWeb"),
					cell: ({ store, today: row }) =>
						row && (
							<span className={row.webReception === "paused" ? "font-semibold text-warn" : undefined}>
								{text.web(row, store.timeZone)}
							</span>
						),
				},
			]}
		/>
	);
}
