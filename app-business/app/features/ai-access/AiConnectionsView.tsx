import { useState } from "react";
import type { AiConnection, AiConnections } from "@shared/contracts/aiAccess";
import { storePath } from "../../lib/api";
import { useT } from "../../lib/i18n";
import { useStore } from "../../lib/store";
import {
	Badge,
	Button,
	ConfirmDialog,
	EmptyState,
	ErrorState,
	Facts,
	Notice,
	Page,
	Section,
	showToast,
	SkeletonRows,
} from "../../ui";
import { useMoment } from "../channels/useMoment";
import { usePeopleQuery, useSend } from "../org/api";
import { UrlRow } from "../store-setup/links/UrlRow";
import { aiAccessMessages, scopeMessages } from "./messages";

/** #2281 AI サービスとの接続の確認と解除。接続の追加は AI サービスの画面から始まる（AiConsent.tsx） */
export function AiConnectionsView() {
	const t = useT(aiAccessMessages);
	const { store, can, isDemo } = useStore();
	const path = storePath(store.id, "/ai-connections");
	const query = usePeopleQuery<AiConnections>(path, { isEnabled: !isDemo });
	const { send, isBusy } = useSend();
	const [asking, setAsking] = useState<AiConnection | null>(null);
	const disconnect = async () => {
		const result = await send("DELETE", `${path}/${asking!.id}`);
		setAsking(null);
		if (result.ok) showToast({ message: t("disconnected") });
		else if (result.error) showToast({ message: result.error, tone: "failed" });
	};
	const body = () => {
		if (isDemo) return <EmptyState title={t("none")} body={t("demoBody")} />;
		if (query.isPending) return <SkeletonRows />;
		if (!query.data) return <ErrorState error={query.error} onRetry={() => void query.refetch()} />;
		const { endpoint, items } = query.data;
		return (
			<>
				<Section title={t("listTitle")} description={items.length > 0 ? t("listHint") : undefined}>
					{items.length === 0 ? (
						<EmptyState title={t("none")} body={endpoint ? t("noneBody") : t("notProvided")} />
					) : (
						<ul aria-label={t("listTitle")} className="divide-y divide-line border-y border-line">
							{items.map((item) => (
								<Connection key={item.id} connection={item} onDisconnect={() => setAsking(item)} />
							))}
						</ul>
					)}
				</Section>
				{endpoint && (
					<Section title={t("addTitle")} description={t("addBody")}>
						<UrlRow url={endpoint.business} />
						{!can("ai_connection:create") && <Notice>{t("addNeedsRole")}</Notice>}
					</Section>
				)}
				{endpoint && (
					<Section title={t("guestTitle")} description={t("guestBody")}>
						<UrlRow url={endpoint.guest} />
					</Section>
				)}
			</>
		);
	};
	return (
		<Page title={t("title")} lead={t("lead")} width="form">
			{body()}
			<ConfirmDialog
				isOpen={asking !== null}
				onClose={() => setAsking(null)}
				onConfirm={() => void disconnect()}
				isBusy={isBusy}
				title={t("disconnectTitle", { name: asking?.client.name ?? "" })}
				body={
					<div className="flex flex-col gap-2">
						<p>{t("disconnectBody")}</p>
						{asking !== null && asking.otherStoreCount > 0 && (
							<p>{t("disconnectOthers", { n: asking.otherStoreCount })}</p>
						)}
					</div>
				}
				confirmLabel={t("disconnect")}
			/>
		</Page>
	);
}

function Connection({ connection, onDisconnect }: { connection: AiConnection; onDisconnect: () => void }) {
	const t = useT(aiAccessMessages);
	const scope = useT(scopeMessages);
	const at = useMoment();
	const { client, memberName, isMine, scopes, lastUsedMs, expiresMs } = connection;
	return (
		<li className="flex flex-col gap-3 py-4">
			<div className="flex flex-wrap items-center justify-between gap-3">
				<div className="flex min-w-0 flex-col gap-0.5">
					<p className="flex flex-wrap items-center gap-2 text-body font-bold">
						{client.name}
						{client.isVerified && <Badge tone="ok">{t("verified")}</Badge>}
					</p>
					<p className="text-note text-ink-3">{client.host ?? t("providerUnknownLine")}</p>
				</div>
				<Button aria-label={`${t("disconnect")}: ${client.name}`} onClick={onDisconnect}>
					{t("disconnect")}
				</Button>
			</div>
			<Facts
				items={[
					{ label: t("member"), value: isMine ? t("mine", { name: memberName }) : memberName },
					{ label: t("scopes"), value: scopes.map((item) => scope(item)).join("、") },
					{ label: t("lastUsed"), value: lastUsedMs === null ? t("notUsed") : at(lastUsedMs) },
					{ label: t("expires"), value: at(expiresMs) },
				]}
			/>
		</li>
	);
}
