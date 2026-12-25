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
