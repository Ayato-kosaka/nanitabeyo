import { DEFAULT_ROLE_PERMISSIONS } from "@shared/domain/permissions";
import { DEMO_STAFF as DEMO_NAMES } from "@shared/domain/ledger/demo";
import type { StaffMember, StoreSummary } from "../../lib/store/types";
import { DEMO_DAY_END_HOUR, DEMO_TIME_ZONE } from "./seed";

/** ログイン無しで開く、お試しの店。/app/demo と、卓の多い /app/demo-large（重さを確かめる） */
export const DEMO_STORE_IDS = ["demo", "demo-large"] as const;
export const isDemoStoreId = (storeId: string | undefined): storeId is (typeof DEMO_STORE_IDS)[number] =>
	DEMO_STORE_IDS.some((id) => id === storeId);

export const demoStore = (storeId: string): StoreSummary => ({
	id: storeId,
	name: storeId === "demo-large" ? "炉ばた 灯り 大きな店" : "炉ばた 灯り",
	organizationId: "demo-org",
	organizationName: "お試しの会社",
	features: [],
	status: "practice",
	role: "owner",
	permissions: DEFAULT_ROLE_PERMISSIONS.owner,
	timeZone: DEMO_TIME_ZONE,
	dayEndHour: DEMO_DAY_END_HOUR,
	openInboxCount: 0,
});

const [manager, hall, trainee] = DEMO_NAMES;
/** お試しの番号は全員 1111 / 111111。画面に書いて出す */
export const DEMO_STAFF: readonly StaffMember[] = [
	{ ...manager!, role: "manager", pinLength: 6 },
	{ ...hall!, role: "staff", pinLength: 4 },
	{ ...trainee!, role: "viewer", pinLength: 4 },
];
export const demoPin = (member: StaffMember) => "1".repeat(member.pinLength);
