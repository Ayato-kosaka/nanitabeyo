import { DEFAULT_ROLE_PERMISSIONS, type BusinessRole } from "@shared/domain/permissions";
import type { RouteConfigEntry } from "@react-router/dev/routes";
import { describe, expect, it } from "vitest";
import routes from "../routes";
import { SCREENS, findScreen, isClosedOnDevice, tabsOf, visibleSections, type Access } from "./screens";

const flatten = (entries: readonly RouteConfigEntry[], base = ""): string[] =>
	entries.flatMap((entry) => {
		const path = [base, entry.path].filter(Boolean).join("/");
		return entry.children ? flatten(entry.children, path) : [path];
	});
const paths = flatten(routes as readonly RouteConfigEntry[]);
const accessOf = (role: BusinessRole, isSharedDevice = false): Access => {
	const permissions = new Set(DEFAULT_ROLE_PERMISSIONS[role]);
	return { can: (permission) => permissions.has(permission), isSharedDevice, isDemo: false };
};

describe("画面の表と URL の表", () => {
	it("片方にしか無い画面が無い", () => {
		const fromScreens = SCREENS.map((screen) =>
			[screen.scope === "org" ? "app/org" : "app/:storeId", screen.path].filter(Boolean).join("/"),
		);
		const fromRoutes = paths.filter((path) => path.startsWith("app/:storeId") || path.startsWith("app/org"));
		expect(fromScreens.toSorted()).toEqual(fromRoutes.toSorted());
	});
	it("決まった道が :id の道に取られない", () => {
		expect(findScreen("/app/s1/ads/new")?.path).toBe("ads/new");
		expect(findScreen("/app/s1/reservations/new")?.path).toBe("reservations/new");
		expect(findScreen("/app/s1/reservations/r-1")?.path).toBe("reservations/:reservationId");
		expect(findScreen("/app/s1/menus/import")?.path).toBe("menus/import");
	});
	it("個人設定・ヘルプ・通知を、店舗のホームとして扱わない", () => {
		for (const path of ["/app/me", "/app/help", "/app/notifications", "/app/start"]) {
			expect(findScreen(path), path).toBeNull();
		}
	});
});

describe("権限で出し分ける", () => {
	it("見るだけの人には、設定やお金の入口を出さない", () => {
		const keys = visibleSections(accessOf("viewer")).map(({ section }) => section.key);
		expect(keys).toContain("ledger");
		expect(keys).not.toContain("org");
		expect(keys).not.toContain("promotion");
	});
	it("店の共用端末では、店長でも会社と書き出しに入れない", () => {
		const access = accessOf("owner", true);
		expect(visibleSections(access).map(({ section }) => section.key)).not.toContain("org");
		expect(tabsOf("insights", access).map((screen) => screen.path)).not.toContain("exports");
	});
	it("お客様への通知文は、デモでは開ける。店の共用端末では、店長でも開けない", () => {
		const screen = findScreen("/app/demo/settings/messages")!;
		const device = accessOf("manager", true);
		expect(isClosedOnDevice(screen, { ...device, isDemo: true })).toBe(false);
		expect(isClosedOnDevice(screen, device)).toBe(true);
		expect(isClosedOnDevice(findScreen("/app/demo/settings/staff")!, { ...device, isDemo: true })).toBe(true);
	});
	it("左の移動を押すと、どの役割でも «使えません» ではない画面が開く", () => {
		for (const role of Object.keys(DEFAULT_ROLE_PERMISSIONS) as BusinessRole[]) {
			const access = accessOf(role);
			for (const { screen } of visibleSections(access)) {
				expect(screen.permission === null || access.can(screen.permission), `${role} ${screen.path}`).toBe(true);
			}
		}
	});
});
