import { Plus, X } from "lucide-react";
import { useT } from "../../lib/i18n";
import { roleMessages } from "../../nav/messages";
import { Button, Field, IconButton, Select } from "../../ui";
import { orgMessages, roleSummaryMessages } from "./messages";
import { hasSameScope, NEW_ROLE, parseScope, scopeKey, useRoleText, type GivableRole, type GivenRole } from "./roles";

type Named = { id: string; name: string };
const ROLES: readonly GivableRole[] = ["admin", "manager", "staff", "viewer"];

/**
 * 役割と、入れる店。ふつうの人は 1 行で済み、2 つの店を見る人だけ行を足す。
 * 本部は全店の役割なので、選ぶと担当する店は全店に固定する。
 */
export function RolesField({
	value,
	onChange,
	stores,
	groups,
	isShowingErrors,
}: {
	value: readonly GivenRole[];
	onChange: (value: GivenRole[]) => void;
	stores: readonly Named[];
	groups: readonly Named[];
	isShowingErrors?: boolean;
}) {
	const t = useT(orgMessages);
	const role = useT(roleMessages);
	const summary = useT(roleSummaryMessages);
	const { scopeOf } = useRoleText(stores, groups);
	const replace = (index: number, next: GivenRole) => onChange(value.map((row, at) => (at === index ? next : row)));
	const scopes = [
		{ value: "all", label: t("allStores") },
		...groups.map((group) => ({ value: `group:${group.id}`, label: t("groupOption", { name: group.name }) })),
		...stores.map((store) => ({ value: `store:${store.id}`, label: store.name })),
	];
	const isDoubled = hasSameScope(value);
	const unused = stores.find((store) => !value.some((row) => row.storeId === store.id));
	// 全店の役割がある人に店ごとの役割を追加しても、変わらないことが多い。担当する店を限っている人にだけ出す
	const canAdd = stores.length > 1 && unused !== undefined && value.every((row) => scopeKey(row) !== "all");
	return (
		<div className="flex flex-col gap-4">
			{value.map((row, index) => (
				<div key={index} className="flex flex-col gap-3 border-b border-line pb-4 last:border-b-0 last:pb-0">
					<div className="flex items-end gap-2">
						<Field label={t("role")} hint={summary(row.role)} className="flex-1">
							<Select
								value={row.role}
								onChange={(next) =>
									replace(index, next === "admin" ? { ...NEW_ROLE, role: next } : { ...row, role: next })
								}
								options={ROLES.map((item) => ({ value: item, label: role(item) }))}
							/>
						</Field>
						{value.length > 1 && (
							<IconButton
								label={t("removeRole", { scope: scopeOf(row) })}
								className="self-start mt-7"
								onClick={() => onChange(value.filter((_, at) => at !== index))}>
								<X aria-hidden className="size-5" />
							</IconButton>
						)}
					</div>
					{/* 1 店だけの会社では、どこの店かを聞かない */}
					{row.role !== "admin" && (stores.length > 1 || groups.length > 0 || scopeKey(row) !== "all") && (
						<Field label={t("scope")} error={isShowingErrors && isDoubled ? t("sameScope") : null}>
							<Select
								value={scopeKey(row)}
								onChange={(next) => replace(index, { ...parseScope(next), role: row.role })}
								options={scopes}
							/>
						</Field>
					)}
				</div>
			))}
			{canAdd && (
				<div>
					<Button
						variant="quiet"
						icon={<Plus aria-hidden className="size-5" />}
						onClick={() => onChange([...value, { role: "staff", storeId: unused.id, groupId: null }])}>
						{t("addRole")}
					</Button>
				</div>
			)}
		</div>
	);
}
