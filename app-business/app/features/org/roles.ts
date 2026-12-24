import type { RoleAssignment } from "@shared/contracts/identity";
import { useT } from "../../lib/i18n";
import { roleMessages } from "../../nav/messages";
import { orgMessages } from "./messages";

type Named = { id: string; name: string };
/** 「関西: 店長」 のような役割の言い方。全店のときは範囲を書かない */
export function useRoleText(stores: readonly Named[], groups: readonly Named[]) {
	const t = useT(orgMessages);
	const role = useT(roleMessages);
	const scopeOf = ({ storeId, groupId }: Omit<RoleAssignment, "role">) => {
		if (storeId === null && groupId === null) return t("allStores");
		const found = storeId ? stores.find(({ id }) => id === storeId) : groups.find(({ id }) => id === groupId);
		return found?.name ?? t("unknownScope");
	};
	return { scopeOf, textOf: (row: RoleAssignment) => t("roleAt", { scope: scopeOf(row), role: role(row.role) }) };
}

export const scopeKey = ({ storeId, groupId }: Omit<RoleAssignment, "role">) =>
	storeId ? `store:${storeId}` : groupId ? `group:${groupId}` : "all";
export function parseScope(key: string): Omit<RoleAssignment, "role"> {
	const [kind, id = null] = key.split(":");
	return { storeId: kind === "store" ? id : null, groupId: kind === "group" ? id : null };
}
export const hasSameScope = (rows: readonly RoleAssignment[]) => new Set(rows.map(scopeKey)).size !== rows.length;

export type GivableRole = "admin" | "manager" | "staff" | "viewer";
export type GivenRole = Omit<RoleAssignment, "role"> & { role: GivableRole };
export const NEW_ROLE: GivenRole = { role: "staff", storeId: null, groupId: null };
