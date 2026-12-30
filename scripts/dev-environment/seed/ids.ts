/** 名前が同じなら、いつ作っても同じ ID。再実行しても同じ行を指す */
import { createHash } from "node:crypto";

export function seedId(name: string): string {
	const hex = createHash("sha256").update(`dev-environment:${name}`).digest("hex");
	return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-4${hex.slice(13, 16)}-8${hex.slice(17, 20)}-${hex.slice(20, 32)}`;
}

export const ORGANIZATION_ID = seedId("organization");
/** 会社の人。logins.ts が、同じ ID でログインを作る */
export const MEMBERS = [
	{ role: "owner", name: "石井 美咲", email: "owner@example.com" },
	{ role: "manager", name: "田中 さやか", email: "manager@example.com" },
	{ role: "staff", name: "小林 結衣", email: "staff@example.com" },
	{ role: "viewer", name: "長谷川 徹", email: "viewer@example.com" },
].map((member) => ({ ...member, id: seedId(`member:${member.role}`), userId: seedId(`user:${member.role}`) }));

/**
 * 見本の投稿者。報酬の画面の状態を 1 人に 1 つずつ割り当てる。logins.ts が、同じ ID でログインを作る。
 * `outdated` は受け取りの条件が変わった後に同意し直していない人、`none` は受け取りの登録をしていない人
 */
export const CREATORS = (
	[
		["見本 あおい", "active"],
		["見本 りく", "active"],
		["見本 みお", "active"],
		["見本 そら", "outdated"],
		["見本 なお", "suspended"],
		["見本 ひな", "none"],
	] as const
).map(([name, account], index) => ({
	name,
	account,
	email: `creator-0${index + 1}@example.com`,
	username: `mihon_creator_0${index + 1}`,
	userId: seedId(`user:creator-0${index + 1}`),
}));

/** 見本の募集と、投稿の料理カテゴリ。登録する ads.ts と、投稿する photos.ts が同じ ID を使う */
export const campaignIdOf = (shopKey: string, campaignKey: string): string =>
	seedId(`${shopKey}:campaign:${campaignKey}`);
export const postCategoryIdOf = (dish: string): string => `seed-ads-${dish}`;

/** 0 以上 1 未満。同じ種なら同じ並び */
export function randomOf(name: string): () => number {
	let state = Number.parseInt(seedId(`random:${name}`).slice(0, 8), 16);
	return () => {
		state = (state + 0x6d2b79f5) >>> 0;
		let t = state;
		t = Math.imul(t ^ (t >>> 15), t | 1);
		t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
		return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
	};
}
