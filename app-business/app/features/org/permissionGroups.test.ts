import { BUSINESS_PERMISSIONS } from "@shared/domain/permissions";
import { expect, test } from "vitest";
import { permissionMessages } from "../../nav/messages";
import { PERMISSION_GROUPS } from "./permissionGroups";

test("役割の表に、すべての権限が 1 回ずつ、呼び名つきで載っている", () => {
	const listed = PERMISSION_GROUPS.flatMap((group) => group.permissions);
	expect([...listed].sort()).toEqual([...BUSINESS_PERMISSIONS].sort());
	expect(listed.filter((permission) => !permissionMessages.ja[permission])).toEqual([]);
});
