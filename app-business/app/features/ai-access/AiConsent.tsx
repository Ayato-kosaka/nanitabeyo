import { useQuery } from "@tanstack/react-query";
import { useState } from "react";
import type { AiAccessRequest, AiAnswer, AiAnswerInput } from "@shared/contracts/aiAccess";
import { DEFAULT_AI_SCOPES, type AiScope } from "@shared/domain/aiAccess";
import { apiFetch, isApiError } from "../../lib/api";
import { useT } from "../../lib/i18n";
import { AuthFrame } from "../../routes/auth/frame";
import { Button, Checkbox, ErrorState, Facts, Notice, Section, SkeletonRows } from "../../ui";
import { uiMessages } from "../../ui/messages";
import { useSend } from "../org/api";
import { aiAccessMessages, scopeHintMessages, scopeMessages } from "./messages";
import { isReturnable } from "./returnUrl";

const isGone = (error: unknown) => isApiError(error) && error.code === "AI_REQUEST_NOT_FOUND";

/**
 * #2281 AI サービスからの接続の要求に、担当者が答える画面。AI サービスの画面から移動して開く。
 *
 * 【設計】相手の名称は相手の申告でしかないため、提供元のドメインと移動先を必ず並べて表示する。
 * 連絡先の閲覧は、要求されていても最初は選択しない。
 */
export function AiConsent({ requestId }: { requestId: string }) {
	const t = useT(aiAccessMessages);
	const ui = useT(uiMessages);
	const path = `/v1/business/me/ai-requests/${encodeURIComponent(requestId)}`;
	const request = useQuery({
		queryKey: ["ai-request", requestId],
		enabled: requestId !== "",
		retry: false,
		queryFn: ({ signal }) => apiFetch<AiAccessRequest>(path, { signal }),
	});
	if (requestId === "" || isGone(request.error)) {
		return <AuthFrame title={t("consentGoneTitle")} lead={t("consentGone")} children={null} />;
	}
	if (request.isPending) {
		return (
			<AuthFrame title={ui("loading")}>
				<SkeletonRows count={3} />
			</AuthFrame>
		);
	}
	if (!request.data) {
		return (
			<AuthFrame title={ui("errorTitle")}>
				<ErrorState error={request.error} onRetry={() => void request.refetch()} />
			</AuthFrame>
		);
	}
	return <Consent request={request.data} path={path} />;
}

function Consent({ request, path }: { request: AiAccessRequest; path: string }) {
	const t = useT(aiAccessMessages);
	const { client, stores, requestedScopes, redirectHost, isLocalRedirect } = request;
	const { send, isBusy } = useSend();
	const [storeIds, setStoreIds] = useState<readonly string[]>(stores.length === 1 ? [stores[0]!.id] : []);
	const [scopes, setScopes] = useState<readonly AiScope[]>(
		requestedScopes.filter((scope) => DEFAULT_AI_SCOPES.includes(scope)),
	);
	const [error, setError] = useState<string | null>(null);
	const [isEnded, setIsEnded] = useState(false);
	const [isReturning, setIsReturning] = useState(false);
	const answer = async (input: AiAnswerInput) => {
		setError(null);
		const result = await send<AiAnswer>("POST", `${path}/answer`, input);
		if (!result.ok) {
			if (result.code === "AI_REQUEST_NOT_FOUND") setIsEnded(true);
			return setError(result.error);
		}
		if (!isReturnable(result.data.redirectTo)) return setIsEnded(true);
		setIsReturning(true);
		window.location.assign(result.data.redirectTo);
	};
	if (isEnded) return <AuthFrame title={t("consentGoneTitle")} lead={t("consentGone")} children={null} />;
	return (
		<AuthFrame title={t("consentTitle", { name: client.name })} lead={t("consentLead")}>
			<Facts
				items={[
					{ label: t("provider"), value: client.host ?? t("providerUnknown") },
					{
						label: t("returnTo"),
						value: isLocalRedirect ? t("returnToLocal", { host: redirectHost }) : redirectHost,
					},
				]}
			/>
			{!client.isVerified && (
				<Notice tone="warn" title={t("unverified")}>
					<p>{t("unverifiedBody")}</p>
				</Notice>
			)}
			{stores.length === 0 ? (
				<Notice title={t("noStore")}>
					<p>{t("noStoreBody")}</p>
				</Notice>
			) : (
				<div>
					<StoreChoice stores={stores} value={storeIds} onChange={setStoreIds} />
					<ScopeChoice requested={requestedScopes} value={scopes} onChange={setScopes} />
					<div className="flex flex-col gap-1.5 text-note text-ink-3">
						<p>{t("dataNotice")}</p>
						<p>{t("revokeNotice")}</p>
					</div>
				</div>
			)}
			{error !== null && (
				<div role="alert">
					<Notice tone="danger">{error}</Notice>
				</div>
			)}
			<div className="flex flex-col gap-2">
				{stores.length > 0 && (
					<Button
						variant="primary"
						size="l"
						isFullWidth
						isBusy={isBusy || isReturning}
						disabledReason={storeIds.length === 0 ? t("chooseStore") : scopes.length === 0 ? t("chooseScope") : null}
						onClick={() => void answer({ accept: true, storeIds: [...storeIds], scopes: [...scopes] })}>
						{t("allow")}
					</Button>
				)}
				<Button size="l" isFullWidth isBusy={isBusy || isReturning} onClick={() => void answer({ accept: false })}>
					{t("deny")}
				</Button>
				{isReturning && (
					<p role="status" className="text-note text-ink-3">
						{t("returning")}
					</p>
				)}
			</div>
		</AuthFrame>
	);
}

const toggled = <T,>(list: readonly T[], item: T, isOn: boolean): readonly T[] =>
	isOn ? [...list, item] : list.filter((each) => each !== item);

function StoreChoice({
	stores,
	value,
	onChange,
}: {
	stores: AiAccessRequest["stores"];
	value: readonly string[];
	onChange: (ids: readonly string[]) => void;
}) {
	const t = useT(aiAccessMessages);
	const hasCompanies = new Set(stores.map((store) => store.organizationId)).size > 1;
	const chosen = stores.find((store) => value.includes(store.id))?.organizationId;
	return (
		<Section title={t("stores")} description={hasCompanies ? t("storesOneCompany") : undefined}>
			<div className="flex flex-col">
				{stores.map((store) => (
					<Checkbox
						key={store.id}
						label={store.name}
						description={hasCompanies ? store.organizationName : undefined}
						checked={value.includes(store.id)}
						disabled={chosen !== undefined && chosen !== store.organizationId}
						onChange={(isOn) => onChange(toggled(value, store.id, isOn))}
					/>
				))}
			</div>
		</Section>
	);
}

function ScopeChoice({
	requested,
	value,
	onChange,
}: {
	requested: readonly AiScope[];
	value: readonly AiScope[];
	onChange: (scopes: readonly AiScope[]) => void;
}) {
	const t = useT(aiAccessMessages);
	const scope = useT(scopeMessages);
	const hint = useT(scopeHintMessages);
	return (
		<Section title={t("scopesToAllow")}>
			<div className="flex flex-col">
				{requested.map((item) => (
					<Checkbox
						key={item}
						label={scope(item)}
						description={hint(item)}
						checked={value.includes(item)}
						onChange={(isOn) => onChange(toggled(value, item, isOn))}
					/>
				))}
			</div>
		</Section>
	);
}
