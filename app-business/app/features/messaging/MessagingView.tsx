import type { MessageSettings } from "@shared/contracts/messaging";
import { useSearchParams } from "react-router";
import { useT } from "../../lib/i18n";
import { useStore } from "../../lib/store";
import { ErrorState, LinkTabs, Notice, Page, SkeletonRows } from "../../ui";
import { useRead } from "../guests/request";
import { BroadcastTab } from "./BroadcastTab";
import { LogTab } from "./LogTab";
import { messagingMessages } from "./messages";
import { SendingTab } from "./SendingTab";
import { TextsTab } from "./TextsTab";

const TABS = ["texts", "sending", "broadcast", "log"] as const;

/** お客様への文面: 文を直す・送り方を決める・送った記録を見る */
export function MessagingView() {
	const t = useT(messagingMessages);
	const { store } = useStore();
	const [params] = useSearchParams();
	const tab = TABS.find((name) => name === params.get("show")) ?? "texts";
	const root = `/app/${store.id}/settings/messages`;
	const query = useRead<MessageSettings>("messages", "/messages/templates");
	const settings = query.data;
	return (
		<Page
			title={t("title")}
			lead={t("lead")}
			isDemo={settings?.isPractice}
			toolbar={
				<LinkTabs
					label={t("tabs")}
					items={TABS.map((name) => ({
						to: name === "texts" ? root : `${root}?show=${name}`,
						label: t(name),
						isActive: name === tab,
					}))}
				/>
			}>
			{settings ? (
				<>
					{settings.practiceChannels.length > 0 && (
						<div className="pb-5">
							<PracticeNotice settings={settings} />
						</div>
					)}
					{tab === "texts" ? (
						<TextsTab settings={settings} />
					) : tab === "sending" ? (
						<SendingTab settings={settings} />
					) : tab === "broadcast" ? (
						<BroadcastTab />
					) : (
						<LogTab />
					)}
				</>
			) : query.isError ? (
				<ErrorState error={query.error} onRetry={() => void query.refetch()} />
			) : (
				<SkeletonRows />
			)}
		</Page>
	);
}

/** 実際には送信しない経路を知らせる。片方だけのときは、その経路の名前を書く */
function PracticeNotice({ settings: { isPractice, practiceChannels } }: { settings: MessageSettings }) {
	const t = useT(messagingMessages);
	const [only] = practiceChannels;
	if (isPractice || !only) {
		return (
			<Notice tone="warn" title={t("practiceTitle")}>
				<p>{t("practiceBody")}</p>
			</Notice>
		);
	}
	return (
		<Notice tone="warn" title={t("practiceOneTitle", { channel: t(only) })}>
			<p>{t("practiceOneBody", { channel: t(only) })}</p>
		</Notice>
	);
}
