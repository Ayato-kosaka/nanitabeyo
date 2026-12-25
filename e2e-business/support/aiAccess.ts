import type { AiAccessRequest, AiConnection, AiConnections } from "@shared/contracts/aiAccess";
import { TODAY } from "./test";

/** #2281 AI サービスとの接続。サーバーが返す形を shared/contracts の型で書く */
export const AI_REQUEST_ID = "nbr_0123456789abcdefghijklmnopqrstuvwxyzABCDEFG";
const at = (time: string) => Date.parse(`${TODAY}T${time}:00+09:00`);
const DAY_MS = 86_400_000;
const CHATGPT = { name: "ChatGPT", host: "chatgpt.com", isVerified: true };
const CLAUDE = { name: "Claude", host: "claude.ai", isVerified: true };
const UNKNOWN = { name: "予約アシスタント Reservation Assistant for Restaurants", host: null, isVerified: false };

const connections: readonly AiConnection[] = [
	{
		id: "00000000-0000-4000-8000-000000000a01",
		client: CLAUDE,
		memberName: "宇佐美 千歳",
		isMine: true,
		scopes: ["reservations:read", "reservations:write"],
		otherStoreCount: 0,
		createdMs: at("09:00") - 12 * DAY_MS,
		lastUsedMs: at("18:42"),
		expiresMs: at("18:42") + 30 * DAY_MS,
	},
	{
		id: "00000000-0000-4000-8000-000000000a02",
		client: CHATGPT,
		memberName: "Maximiliana von Habsburg-Lothringen",
		isMine: false,
		scopes: ["reservations:read", "reservations:write", "guests:contact"],
		otherStoreCount: 2,
		createdMs: at("11:30") - 3 * DAY_MS,
		lastUsedMs: at("11:30") - DAY_MS,
		expiresMs: at("11:30") + 29 * DAY_MS,
	},
	{
		id: "00000000-0000-4000-8000-000000000a03",
		client: UNKNOWN,
		memberName: "宇佐美 千歳",
		isMine: true,
		scopes: ["reservations:read"],
		otherStoreCount: 0,
		createdMs: at("15:00"),
		lastUsedMs: null,
		expiresMs: at("15:00") + 30 * DAY_MS,
	},
];
export function aiData(kind: string, path: string): unknown {
	if (path !== "/ai-connections") return undefined;
	const count = kind === "empty" ? 0 : kind === "one" ? 1 : connections.length;
	const endpoint = { business: "https://api.example.com/mcp/business", guest: "https://api.example.com/mcp" };
	return { endpoint, items: connections.slice(0, count) } satisfies AiConnections;
}

const COMPANY = { organizationId: "00000000-0000-4000-8000-000000000b01", organizationName: "灯り商店" };
const OTHER = { organizationId: "00000000-0000-4000-8000-000000000b02", organizationName: "港のごはん株式会社" };
export const aiRequest = (extra: Partial<AiAccessRequest> = {}): AiAccessRequest => ({
	client: CLAUDE,
	redirectHost: "claude.ai",
	isLocalRedirect: false,
	requestedScopes: ["reservations:read", "reservations:write", "guests:contact"],
	expiresMs: at("19:30"),
	stores: [
		{ id: "00000000-0000-4000-8000-000000000c01", name: "炭火焼鳥と土鍋ごはん 灯り 三軒茶屋駅前本店", ...COMPANY },
		{ id: "00000000-0000-4000-8000-000000000c02", name: "灯り 下北沢店", ...COMPANY },
		{ id: "00000000-0000-4000-8000-000000000c03", name: "港のごはん 横浜店", ...OTHER },
	],
	...extra,
});
export const unknownAiRequest = aiRequest({ client: UNKNOWN, redirectHost: "localhost", isLocalRedirect: true });
