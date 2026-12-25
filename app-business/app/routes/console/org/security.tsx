import { useState } from "react";
import type { OrganizationSecurity, StorePinPolicy } from "@shared/contracts/identity";
import { orgPath, usePeopleQuery, useSend } from "../../../features/org/api";
import { orgMessages } from "../../../features/org/messages";
import { OrgPage, type Organization } from "../../../features/org/OrgPage";
import { SsoSection } from "../../../features/org/SsoSection";
import { storePath } from "../../../lib/api";
import { useT } from "../../../lib/i18n";
import {
	Button,
	ConfirmDialog,
	ErrorState,
	Field,
	FormStack,
	List,
	ListRow,
	Notice,
	RadioList,
	Section,
	Select,
	Sheet,
	showToast,
	SkeletonRows,
	Switch,
} from "../../../ui";

const MINUTES = [1, 3, 5, 10, 15, 30, 60];

export default function OrgSecurityScreen() {
	const t = useT(orgMessages);
	return (
		<OrgPage title={t("securityTitle")} lead={t("securityLead")} permission="member:write" width="form">
			{(organization) => <Security organization={organization} />}
		</OrgPage>
	);
}

type StoreRow = OrganizationSecurity["stores"][number];

function Security({ organization }: { organization: Organization }) {
	const t = useT(orgMessages);
	const path = orgPath(organization.id, "/security");
	const security = usePeopleQuery<OrganizationSecurity>(path);
	const { send, isBusy } = useSend();
	const [isAsking, setIsAsking] = useState(false);
	const [opened, setOpened] = useState<StoreRow | null>(null);
	if (security.isPending) return <SkeletonRows />;
	if (!security.data) return <ErrorState error={security.error} onRetry={() => void security.refetch()} />;
	const { requireSecondFactor, membersWithoutSecondFactor: missing, stores } = security.data;
	const setRequired = async (isRequired: boolean) => {
		const result = await send("PUT", path, { requireSecondFactor: isRequired });
		setIsAsking(false);
		if (result.ok) showToast({ message: t(isRequired ? "requireOnDone" : "requireOffDone") });
		else if (result.error) showToast({ message: result.error, tone: "failed" });
	};
	return (
		<>
			<Section title={t("colFactor")}>
				<Switch
					label={t("requireFactor")}
					description={t("requireFactorHint")}
					checked={requireSecondFactor}
					onChange={(next) => (next && missing.length > 0 ? setIsAsking(true) : void setRequired(next))}
				/>
				{missing.length > 0 ? (
					<Notice title={t("factorMissing", { n: missing.length })}>
						<p>{missing.map((member) => member.name).join("、")}</p>
					</Notice>
				) : (
					<p className="text-note text-ink-3">{t("factorAll")}</p>
				)}
			</Section>
			<Section title={t("pinSection")} description={t("pinSectionHint")}>
				<List label={t("pinSection")}>
					{stores.map((store) => (
						<ListRow
							key={store.storeId}
							title={store.name}
							description={t("pinSummary", {
								minutes: store.pinIdleMinutes,
								scope: t(store.pinScope === "every_write" ? "pinEvery" : "pinManager"),
							})}
							onClick={() => setOpened(store)}
						/>
					))}
				</List>
			</Section>
			<SsoSection organizationId={organization.id} canRequest={organization.can("security:write")} />
			{opened && <PinPolicySheet store={opened} onClose={() => setOpened(null)} />}
			<ConfirmDialog
				isOpen={isAsking}
				onClose={() => setIsAsking(false)}
				onConfirm={() => void setRequired(true)}
				isBusy={isBusy}
				isDanger={false}
				title={t("requireTitle")}
				confirmLabel={t("requireConfirm")}
				body={
					<div className="flex flex-col gap-3">
						<p>{t("requireBody", { n: missing.length })}</p>
						<p className="font-bold">{missing.map((member) => member.name).join("、")}</p>
					</div>
				}
			/>
		</>
	);
}

function PinPolicySheet({ store, onClose }: { store: StoreRow; onClose: () => void }) {
	const t = useT(orgMessages);
	const { send, isBusy } = useSend();
	const [minutes, setMinutes] = useState(store.pinIdleMinutes);
	const [scope, setScope] = useState<StorePinPolicy["pinScope"]>(store.pinScope);
	const [error, setError] = useState<string | null>(null);
	const save = async () => {
		const policy: StorePinPolicy = { pinIdleMinutes: minutes, pinScope: scope };
		const result = await send("PUT", storePath(store.storeId, "/pin-policy"), policy);
		if (!result.ok) return setError(result.error);
		showToast({ message: t("pinSaved") });
		onClose();
	};
	return (
		<Sheet
			isOpen
			onClose={onClose}
			title={t("pinSection")}
			description={store.name}
			footer={
				<Button variant="primary" isBusy={isBusy} onClick={() => void save()}>
					{t("save")}
				</Button>
			}>
			<FormStack>
				{error && (
					<div role="alert">
						<Notice tone="danger">{error}</Notice>
					</div>
				)}
				<Field label={t("pinIdle")}>
					<Select
						value={String(minutes)}
						onChange={(next) => setMinutes(Number(next))}
						// 一覧に無い分数が決めてある店でも、いまの値を選んだまま見せる
						options={[...new Set([...MINUTES, store.pinIdleMinutes])]
							.sort((a, b) => a - b)
							.map((item) => ({ value: String(item), label: t("pinMinutes", { n: item }) }))}
					/>
				</Field>
				<div className="flex flex-col gap-1.5">
					<p className="text-body font-semibold">{t("pinScope")}</p>
					<RadioList
						label={t("pinScope")}
						value={scope}
						onChange={setScope}
						options={[
							{ value: "every_write", label: t("pinEvery"), description: t("pinEveryHint") },
							{ value: "manager_only", label: t("pinManager"), description: t("pinManagerHint") },
						]}
					/>
				</div>
			</FormStack>
		</Sheet>
	);
}
