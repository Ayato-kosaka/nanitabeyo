import type { OpsContentReport, OpsStoreReport } from "@shared/contracts/ops";
import { useSearchParams } from "react-router";
import { ContentReportCard, StoreReportCard } from "../../features/store-setup/ops/ContentReportCard";
import { ReviewList, StatusFilter } from "../../features/store-setup/ops/parts";
import { PublishedContents } from "../../features/store-setup/ops/PublishedContents";
import { contentMessages } from "../../features/store-setup/ops/reviewMessages";
import { StoppedContents } from "../../features/store-setup/ops/StoppedContents";
import { useT } from "../../lib/i18n";
import { ChipGroup, Page } from "../../ui";

const VIEWS = ["reports", "storeReports", "published", "stopped"] as const;
const QUEUES: readonly View[] = ["reports", "storeReports"];
type View = (typeof VIEWS)[number];
const LEADS = {
	reports: "reportsLead",
	storeReports: "storeReportsLead",
	published: "publishedLead",
	stopped: "stoppedLead",
} as const;

/** 掲載内容の審査。通報・店舗情報の報告・店舗が公開した内容・掲載を停止した内容 */
export default function OpsContentsScreen() {
	const t = useT(contentMessages);
	const [params, setParams] = useSearchParams();
	const view = VIEWS.find((value) => value === params.get("view")) ?? "reports";
	const status = params.get("status") === "done" ? "done" : "pending";
	const show = (next: { view: View; status?: "pending" | "done" }) =>
		setParams(next.status === "done" ? { view: next.view, status: "done" } : { view: next.view }, { replace: true });
	return (
		<Page title={t("title")}>
			<div className="flex max-w-form flex-col gap-5">
				<ChipGroup
					label={t("view")}
					value={view}
					onChange={(value) => show({ view: value })}
					options={VIEWS.map((value) => ({ value, label: t(value) }))}
				/>
				<p className="text-body text-ink-2">{t(LEADS[view])}</p>
				{QUEUES.includes(view) && <StatusFilter value={status} onChange={(value) => show({ view, status: value })} />}
				{view === "reports" && (
					<ReviewList<OpsContentReport>
						path="content-reports"
						status={status}
						empty={t(status === "pending" ? "noneReports" : "noneDone")}>
						{(item) => <ContentReportCard item={item} />}
					</ReviewList>
				)}
				{view === "storeReports" && (
					<ReviewList<OpsStoreReport>
						path="store-reports"
						status={status}
						empty={t(status === "pending" ? "noneStoreReports" : "noneDone")}>
						{(item) => <StoreReportCard item={item} />}
					</ReviewList>
				)}
				{view === "published" && <PublishedContents />}
				{view === "stopped" && <StoppedContents />}
			</div>
		</Page>
	);
}
