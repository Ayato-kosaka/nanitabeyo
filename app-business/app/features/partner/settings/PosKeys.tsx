import type { IssuedPosKey, PosKey } from "@shared/contracts/posConnection";
import { PARTNER_SCOPES, type PartnerScope } from "@shared/domain/partnerScopes";
import { useState } from "react";
import { useT } from "../../../lib/i18n";
import {
	Button,
	Checkbox,
	ConfirmDialog,
	Field,
	FormStack,
	Input,
	List,
	ListRow,
	Section,
	Sheet,
	showToast,
} from "../../../ui";
import { posMessages, scopeMessages } from "./messages";
import { SecretDialog } from "./SecretDialog";
import { POS_PATH, useMoment, usePosSend } from "./usePos";

/** 客の電話番号とアレルギーは、使うレジだけが自分で選ぶ */
const DEFAULT_SCOPES: readonly PartnerScope[] = ["reservations:read", "tables:write", "tickets:write", "embed:launch"];

export function PosKeys({ keys }: { keys: readonly PosKey[] }) {
	const t = useT(posMessages);
	const scopeText = useT(scopeMessages);
	const moment = useMoment();
	const { send, isBusy } = usePosSend();
	const [isIssuing, setIsIssuing] = useState(false);
	const [secret, setSecret] = useState<string | null>(null);
	const [revoking, setRevoking] = useState<PosKey | null>(null);
	const revoke = async (key: PosKey) => {
		const sent = await send("DELETE", `${POS_PATH}/keys/${key.id}`);
		setRevoking(null);
		if (sent.ok) showToast({ message: t("revoked") });
	};
	return (
		<Section
			title={t("keys")}
			description={t("keysLead")}
			aside={<Button onClick={() => setIsIssuing(true)}>{t("issue")}</Button>}>
			{keys.length === 0 ? (
				<p className="text-body text-ink-3">{t("noKeys")}</p>
			) : (
				<List label={t("keys")}>
					{keys.map((key) => (
						<ListRow
							key={key.id}
							title={<span className="break-words">{key.name}</span>}
							description={
								<>
									<span className="font-mono">{key.prefix}…</span>{" "}
									{key.lastUsedMs === null ? t("unused") : t("usedAt", { at: moment(key.lastUsedMs) })}
									<br />
									{key.scopes.map((scope) => scopeText(scope)).join("、")}
								</>
							}
							trailing={
								<Button variant="quiet" onClick={() => setRevoking(key)} aria-label={`${key.name} ${t("revoke")}`}>
									{t("revoke")}
								</Button>
							}
						/>
					))}
				</List>
			)}
			{isIssuing && (
				<IssueSheet
					onClose={() => setIsIssuing(false)}
					onIssued={(value) => {
						setIsIssuing(false);
						setSecret(value);
					}}
				/>
			)}
			<SecretDialog title={t("issuedTitle")} body={t("issuedBody")} secret={secret} onClose={() => setSecret(null)} />
			<ConfirmDialog
				isOpen={revoking !== null}
				onClose={() => setRevoking(null)}
				onConfirm={() => revoking && void revoke(revoking)}
				isBusy={isBusy}
				title={t("revokeTitle", { name: revoking?.name ?? "" })}
				body={t("revokeBody")}
				confirmLabel={t("revoke")}
			/>
		</Section>
	);
}

function IssueSheet({ onClose, onIssued }: { onClose: () => void; onIssued: (secret: string) => void }) {
	const t = useT(posMessages);
	const scopeText = useT(scopeMessages);
	const { send, isBusy } = usePosSend();
	const [name, setName] = useState("");
	const [scopes, setScopes] = useState<readonly PartnerScope[]>(DEFAULT_SCOPES);
	const [isTried, setIsTried] = useState(false);
	const issue = async () => {
		setIsTried(true);
		if (!name.trim() || scopes.length === 0) return;
		const sent = await send<IssuedPosKey>(
			"POST",
			`${POS_PATH}/keys`,
			{ name, scopes },
			{ quietCodes: ["API_KEY_LIMIT"] },
		);
		if (sent.ok) onIssued(sent.data.secret);
		else if (sent.code === "API_KEY_LIMIT") showToast({ message: t("keyLimit"), tone: "failed" });
	};
	return (
		<Sheet
			isOpen
			onClose={onClose}
			title={t("issueTitle")}
			footer={
				<>
					<Button onClick={onClose}>{t("cancel")}</Button>
					<Button variant="primary" isBusy={isBusy} onClick={() => void issue()}>
						{t("issueConfirm")}
					</Button>
				</>
			}>
			<FormStack>
				<Field
					label={t("keyName")}
					hint={t("keyNameHint")}
					isRequired
					error={isTried && !name.trim() ? t("keyNameRequired") : null}>
					<Input value={name} maxLength={50} autoComplete="off" onChange={(event) => setName(event.target.value)} />
				</Field>
				<fieldset className="flex flex-col gap-1">
					<legend className="pb-1 text-body font-semibold">{t("scopes")}</legend>
					{PARTNER_SCOPES.map((scope) => (
						<Checkbox
							key={scope}
							label={scopeText(scope)}
							checked={scopes.includes(scope)}
							onChange={(isOn) => setScopes(isOn ? [...scopes, scope] : scopes.filter((item) => item !== scope))}
						/>
					))}
					{isTried && scopes.length === 0 && (
						<p role="alert" className="text-note text-danger">
							{t("scopesRequired")}
						</p>
					)}
				</fieldset>
			</FormStack>
		</Sheet>
	);
}
