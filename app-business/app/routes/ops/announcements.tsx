import type { Announcement } from "@shared/contracts/ops";
import { useQuery } from "@tanstack/react-query";
import { useWhen } from "../../features/org/when";
import { AnnouncementForm } from "../../features/store-setup/ops/AnnouncementForm";
import { announcementMessages } from "../../features/store-setup/ops/reviewMessages";
import { Loaded } from "../../features/store-setup/SettingsPage";
import { apiFetch } from "../../lib/api";
import { useT } from "../../lib/i18n";
import { Badge, EmptyState, Page, Section } from "../../ui";

/** 運営から店舗へのお知らせ */
export default function OpsAnnouncementsScreen() {
	const t = useT(announcementMessages);
	const when = useWhen("Asia/Tokyo");
	const announcements = useQuery({
		queryKey: ["store-settings", "ops", "announcements"],
		networkMode: "always",
		queryFn: ({ signal }) => apiFetch<Announcement[]>("/v1/admin/announcements", { signal }),
	});
	return (
		<Page title={t("title")} lead={t("lead")} width="form">
			<Section title={t("compose")}>
				<AnnouncementForm />
			</Section>
			<Section title={t("history")} description={t("historyNote")}>
				<Loaded query={announcements}>
					{(items) =>
						items.length === 0 ? (
							<EmptyState title={t("none")} />
						) : (
							<ul className="divide-y divide-line border-y border-line">
								{items.map((item) => (
									<li key={item.id} className="flex flex-col gap-1.5 py-4">
										<div className="flex flex-wrap items-center gap-2">
											<h3 className="text-body font-bold [overflow-wrap:anywhere]">{item.title}</h3>
											{item.sendsEmail && (
												<Badge tone={item.queuedEmails > 0 ? "warn" : undefined}>
													{item.queuedEmails > 0 ? t("mailing", { n: item.queuedEmails }) : t("mailed")}
												</Badge>
											)}
										</div>
										<p className="text-body whitespace-pre-line text-ink-2 [overflow-wrap:anywhere]">{item.body}</p>
										<p className="text-note text-ink-3">
											{t("result", {
												date: when.dateTime(new Date(item.publishedMs).toISOString()),
												organizations: item.organizations,
												people: item.people,
												read: item.readPeople,
											})}
										</p>
									</li>
								))}
							</ul>
						)
					}
				</Loaded>
			</Section>
		</Page>
	);
}
