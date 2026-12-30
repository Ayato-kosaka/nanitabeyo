import { Check, Minus } from "lucide-react";
import { useState } from "react";
import type { RoleSummary } from "@shared/contracts/identity";
import {
	canDelegate,
	DEFAULT_ROLE_PERMISSIONS,
	type BusinessPermission,
	type BusinessRole,
} from "@shared/domain/permissions";
import { orgPath, usePeopleQuery, useSend } from "../../../features/org/api";
import { orgMessages, roleSummaryMessages } from "../../../features/org/messages";
import { OrgPage, type Organization } from "../../../features/org/OrgPage";
import { PERMISSION_GROUPS } from "../../../features/org/permissionGroups";
import { cx } from "../../../lib/cx";
import { useT } from "../../../lib/i18n";
import { permissionMessages, roleMessages } from "../../../nav/messages";
import {
	Button,
	Checkbox,
	ChipGroup,
	ConfirmDialog,
	ErrorState,
	List,
	SaveBar,
	showToast,
	SkeletonRows,
} from "../../../ui";

export default function OrgRolesScreen() {
	const t = useT(orgMessages);
	return (
		<OrgPage title={t("rolesTitle")} lead={t("rolesLead")} permission="member:write">
			{(organization) => <Roles organization={organization} />}
		</OrgPage>
	);
}

type Draft = Partial<Record<BusinessRole, ReadonlySet<BusinessPermission>>>;

function Roles({ organization }: { organization: Organization }) {
	const t = useT(orgMessages);
	const roleName = useT(roleMessages);
	const summary = useT(roleSummaryMessages);
	const permissionName = useT(permissionMessages);
	const path = orgPath(organization.id, "/roles");
	const roles = usePeopleQuery<RoleSummary[]>(path);
	const { send, isBusy } = useSend();
	const [draft, setDraft] = useState<Draft>({});
	const [phoneRole, setPhoneRole] = useState<BusinessRole>("manager");
	const [isAsking, setIsAsking] = useState(false);
	if (roles.isPending) return <SkeletonRows count={10} />;
	if (!roles.data) return <ErrorState error={roles.error} onRetry={() => void roles.refetch()} />;

	const grantedOf = (role: RoleSummary) => draft[role.role] ?? new Set(role.permissions);
	const changes = roles.data.flatMap((role) => {
		const next = grantedOf(role);
		const added = [...next].filter((item) => !role.permissions.includes(item));
		const removed = role.permissions.filter((item) => !next.has(item));
		return added.length + removed.length > 0 ? [{ role, added, removed }] : [];
	});
	const toggle = (role: RoleSummary, permission: BusinessPermission, isOn: boolean) => {
		const next = new Set(grantedOf(role));
		if (isOn) next.add(permission);
		else next.delete(permission);
		setDraft({ ...draft, [role.role]: next });
	};
	const save = async () => {
		for (const { role } of changes) {
			const result = await send("PUT", `${path}/${role.role}`, { permissions: [...grantedOf(role)] });
			if (!result.ok) {
				setIsAsking(false);
				if (result.error) showToast({ message: result.error, tone: "failed" });
				return;
			}
		}
		await roles.refetch();
		setDraft({});
		setIsAsking(false);
		showToast({ message: t("roleSaved") });
	};
	const isAtDefault = (role: RoleSummary) => {
		const defaults = DEFAULT_ROLE_PERMISSIONS[role.role];
		const now = grantedOf(role);
		return now.size === defaults.length && defaults.every((item) => now.has(item));
	};
	const resetButton = (role: RoleSummary) =>
		role.isCustomizable &&
		!isAtDefault(role) && (
			<Button
				variant="quiet"
				className="-mx-2 px-2 text-note"
				onClick={() => setDraft({ ...draft, [role.role]: new Set(DEFAULT_ROLE_PERMISSIONS[role.role]) })}>
				{t("resetRole")}
			</Button>
		);

	/** 役割 1 つ × できること 1 つ。足し引きできる所だけが押せる */
	const cell = (role: RoleSummary, permission: BusinessPermission) => {
		const isOn = grantedOf(role).has(permission);
		const canChange =
			isOn || canDelegate(permission, role.role) || DEFAULT_ROLE_PERMISSIONS[role.role].includes(permission);
		if (role.isCustomizable && canChange) {
			return (
				<Checkbox
					checked={isOn}
					onChange={(next) => toggle(role, permission, next)}
					label={<span className="sr-only">{`${roleName(role.role)}: ${permissionName(permission)}`}</span>}
				/>
			);
		}
		if (isOn) {
			return (
				<span className="flex min-h-tap items-center">
					<Check role="img" aria-label={t("can")} className="mx-0.5 size-5 text-ink-2" />
				</span>
			);
		}
		return role.isCustomizable ? (
			<span className="flex min-h-tap items-center text-note text-ink-3">{t("companyOnly")}</span>
		) : (
			<span className="flex min-h-tap items-center">
				<Minus role="img" aria-label={t("cannot")} className="mx-0.5 size-5 text-ink-3" />
			</span>
		);
	};
	const selected = roles.data.find((role) => role.role === phoneRole)!;
	return (
		<>
			{/* 広い画面: 5 つの役割を横に並べて見比べる */}
			<div className="overflow-clip rounded-l border border-line bg-surface max-md:hidden">
				<table className="w-full table-fixed border-collapse">
					<caption className="sr-only">{t("rolesTitle")}</caption>
					<thead className="sticky top-0 z-[5] bg-canvas">
						<tr className="border-b border-line align-top">
							<td className="w-[34%]" />
							{roles.data.map((role) => (
								<th key={role.role} scope="col" className="px-3 py-2 text-left">
									<span className="block text-body font-bold">{roleName(role.role)}</span>
									<span className="block text-note font-normal text-ink-3">
										{t("rolePeople", { n: role.memberCount + role.staffCount })}
									</span>
									{resetButton(role)}
								</th>
							))}
						</tr>
					</thead>
					{PERMISSION_GROUPS.map((group) => (
						<tbody key={group.label}>
							<tr>
								<th
									scope="rowgroup"
									colSpan={6}
									className="border-b border-line bg-quiet px-[18px] py-2 text-left text-data font-bold">
									{group.label}
								</th>
							</tr>
							{group.permissions.map((permission) => (
								<tr key={permission} className="border-b border-line-row">
									<th scope="row" className="py-1 pr-3 pl-[18px] text-left text-data font-normal">
										{permissionName(permission)}
									</th>
									{roles.data.map((role) => (
										<td key={role.role} className="px-3">
											{cell(role, permission)}
										</td>
									))}
								</tr>
							))}
						</tbody>
					))}
				</table>
			</div>

			{/* スマホ: 役割を 1 つ選択し、縦に見る */}
			<div className="flex flex-col gap-4 md:hidden">
				<ChipGroup
					label={t("role")}
					value={phoneRole}
					onChange={setPhoneRole}
					options={roles.data.map((role) => ({ value: role.role, label: roleName(role.role) }))}
				/>
				<div className="flex items-center justify-between gap-3">
					<p className="text-note text-ink-3">
						{summary(phoneRole)}
						<br />
						{t("rolePeople", { n: selected.memberCount + selected.staffCount })}
					</p>
					{resetButton(selected)}
				</div>
				{PERMISSION_GROUPS.map((group) => (
					<section key={group.label}>
						<h2 className="pb-1 text-section font-bold">{group.label}</h2>
						<List>
							{group.permissions.map((permission) => (
								<li key={permission} className="flex items-center justify-between gap-3">
									<span className={cx("py-2 text-body", !grantedOf(selected).has(permission) && "text-ink-3")}>
										{permissionName(permission)}
									</span>
									{cell(selected, permission)}
								</li>
							))}
						</List>
					</section>
				))}
			</div>

			<SaveBar
				isDirty={changes.length > 0}
				isSaving={isBusy}
				onSave={() => setIsAsking(true)}
				onDiscard={() => setDraft({})}
			/>
			<ConfirmDialog
				isOpen={isAsking}
				onClose={() => setIsAsking(false)}
				onConfirm={() => void save()}
				isBusy={isBusy}
				isDanger={false}
				title={t("roleSaveTitle")}
				confirmLabel={t("roleSave")}
				body={
					<div className="flex flex-col gap-4">
						<p>{t("roleSaveBody")}</p>
						{changes.map(({ role, added, removed }) => (
							<div key={role.role} className="flex flex-col gap-1">
								<p className="font-bold">
									{t("roleAffects", {
										role: roleName(role.role),
										members: role.memberCount,
										staff: role.staffCount,
									})}
								</p>
								{added.length > 0 && (
									<p>
										{t("addedN", { n: added.length })}: {added.map((item) => permissionName(item)).join("、")}
									</p>
								)}
								{removed.length > 0 && (
									<p>
										{t("removedN", { n: removed.length })}: {removed.map((item) => permissionName(item)).join("、")}
									</p>
								)}
							</div>
						))}
					</div>
				}
			/>
		</>
	);
}
