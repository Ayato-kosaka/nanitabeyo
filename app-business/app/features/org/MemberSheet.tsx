import { useState } from "react";
import { MEMBER_END_REASONS, type MemberEndReason, type MemberSummary } from "@shared/contracts/identity";
import { useT } from "../../lib/i18n";
import {
	Button,
	ConfirmDialog,
	Facts,
	Field,
	FormStack,
	Input,
	Notice,
	Section,
	Select,
	Sheet,
	showToast,
} from "../../ui";
import { orgPath, useSend } from "./api";
import { memberReasonMessages, orgMessages } from "./messages";
import { hasSameScope, NEW_ROLE, scopeKey, useRoleText, type GivenRole } from "./roles";
import { RolesField } from "./RolesField";
import { useWhen } from "./when";

type Named = { id: string; name: string };
type Asking = "suspend" | "remove" | "reset";

export function MemberSheet({
	member,
	onClose,
	organizationId,
	stores,
	groups,
	timeZone,
	canEditPeople,
	canResetFactor,
}: {
	member: MemberSummary;
	onClose: () => void;
	organizationId: string;
	stores: readonly Named[];
	groups: readonly Named[];
	timeZone: string;
	/** 会社の人を変える権限（member:write） */
	canEditPeople: boolean;
	canResetFactor: boolean;
}) {
	const t = useT(orgMessages);
	const reasonText = useT(memberReasonMessages);
	const when = useWhen(timeZone);
	const { textOf } = useRoleText(stores, groups);
	const { send, isBusy } = useSend();
	const isOwner = member.roles.some((row) => row.role === "owner");
	const [name, setName] = useState(member.name);
	const [roles, setRoles] = useState<GivenRole[] | null>(
		isOwner ? null : (member.roles as readonly GivenRole[]).slice(),
	);
	const [hasTried, setHasTried] = useState(false);
	const [error, setError] = useState<string | null>(null);
	const [asking, setAsking] = useState<Asking | null>(null);
	const [reason, setReason] = useState<MemberEndReason>("left");
	const canEdit = canEditPeople && member.canEdit;
	const path = orgPath(organizationId, `/members/${member.id}`);

	const isRoleChanged =
		roles !== null &&
		JSON.stringify(roles.map((row) => [row.role, scopeKey(row)])) !==
			JSON.stringify(member.roles.map((row) => [row.role, scopeKey(row)]));
	const isDirty = name.trim() !== member.name || isRoleChanged;
	const save = async () => {
		setHasTried(true);
		if (name.trim() === "" || (roles && hasSameScope(roles))) return;
		setError(null);
		const result = await send("PATCH", path, {
			...(name.trim() !== member.name ? { name: name.trim() } : {}),
			...(isRoleChanged ? { roles } : {}),
		});
		if (!result.ok) return setError(result.error);
		showToast({ message: t("saved") });
		onClose();
	};
	const act = async (action: "suspend" | "resume" | "remove" | "reset") => {
		setError(null);
		const result =
			action === "reset"
				? await send("DELETE", `${path}/second-factor`)
				: await send("POST", `${path}/${action}`, action === "resume" ? undefined : { reason });
		setAsking(null);
		if (!result.ok) return setError(result.error);
		showToast({ message: t(DONE[action], { name: member.name }) });
		onClose();
	};
	return (
		<Sheet
			isOpen
			onClose={onClose}
			title={member.name}
			description={member.email ?? undefined}
			footer={
				canEdit && (
					<Button
						variant="primary"
						isBusy={isBusy && asking === null}
						onClick={() => (isDirty ? void save() : onClose())}>
						{t("save")}
					</Button>
				)
			}>
			<FormStack>
				{error && (
					<div role="alert">
						<Notice tone="danger">{error}</Notice>
					</div>
				)}
				{member.status === "suspended" && (
					<Notice
						tone="warn"
						title={t("suspended")}
						action={canEdit && <Button onClick={() => void act("resume")}>{t("resume")}</Button>}
					/>
				)}
				<Facts
					items={[
						{
							label: t("colLast"),
							value: member.lastActiveAt ? when.dateTime(member.lastActiveAt) : t("neverUsed"),
						},
						{ label: t("colFactor"), value: member.hasSecondFactor ? t("factorOn") : t("factorOff") },
						...(canEdit && !isOwner ? [] : [{ label: t("colRoles"), value: member.roles.map(textOf).join("、") }]),
					]}
				/>
				{!canEdit && <Notice>{member.isMe ? t("selfOnly") : t("viewOnly")}</Notice>}
				{canEdit && (
					<>
						<Field
							label={t("memberName")}
							hint={t("memberNameHint")}
							error={hasTried && name.trim() === "" ? t("needName") : null}>
							<Input
								value={name}
								maxLength={100}
								autoComplete="off"
								onChange={(event) => setName(event.target.value)}
							/>
						</Field>
						{roles ? (
							<RolesField
								value={roles}
								onChange={setRoles}
								stores={stores}
								groups={groups}
								isShowingErrors={hasTried}
							/>
						) : (
							<Notice
								action={<Button onClick={() => setRoles([{ ...NEW_ROLE, role: "admin" }])}>{t("demoteOwner")}</Button>}>
								{t("ownerNote")}
							</Notice>
						)}
						<Section title={t("stopSection")} description={t("stopBody")} className="border-t border-line pt-5 pb-0">
							<div className="flex flex-wrap gap-2">
								{member.status === "active" && <Button onClick={() => setAsking("suspend")}>{t("suspend")}</Button>}
								<Button className="text-danger" onClick={() => setAsking("remove")}>
									{t("remove")}
								</Button>
							</div>
						</Section>
						{canResetFactor && member.hasSecondFactor && (
							<Section
								title={t("resetFactor")}
								description={t("resetFactorHint")}
								className="border-t border-line pt-5 pb-0">
								<div>
									<Button onClick={() => setAsking("reset")}>{t("resetFactor")}</Button>
								</div>
							</Section>
						)}
					</>
				)}
			</FormStack>
			<ConfirmDialog
				isOpen={asking !== null}
				onClose={() => setAsking(null)}
				onConfirm={() => asking && void act(asking)}
				isBusy={isBusy}
				isDanger={asking !== "suspend"}
				title={asking ? t(`${asking === "reset" ? "resetFactor" : asking}Title`, { name: member.name }) : ""}
				confirmLabel={asking ? t(asking === "reset" ? "resetFactor" : asking) : ""}
				body={
					asking && (
						<div className="flex flex-col gap-4">
							<p>{t(`${asking === "reset" ? "resetFactor" : asking}Body`)}</p>
							{asking === "remove" && member.connectionKeyCount > 0 && (
								<Notice tone="warn">{t("removeKeys", { n: member.connectionKeyCount })}</Notice>
							)}
							{asking !== "reset" && (
								<Field label={t("reason")}>
									<Select
										value={reason}
										onChange={setReason}
										options={MEMBER_END_REASONS.map((item) => ({ value: item, label: reasonText(item) }))}
									/>
								</Field>
							)}
						</div>
					)
				}
			/>
		</Sheet>
	);
}
const DONE = {
	suspend: "suspendDone",
	resume: "resumeDone",
	remove: "removeDone",
	reset: "resetFactorDone",
} as const;
