import { describe, expect, it } from "vitest";
import { embedPathOf } from "./links";

const at = (path: string) => embedPathOf(new URL(path, "https://ledger.example.com"));

describe("embedPathOf", () => {
	it("台帳・予約・お客様のリンクは、POS の画面の中の同じ画面を開く", () => {
		expect(at("/app/s1/ledger?date=2026-12-24&r=x")).toBe("/embed/ledger?date=2026-12-24&r=x");
		expect(at("/app/s1/ledger/list?date=2026-12-24")).toBe("/embed/ledger?date=2026-12-24&view=list");
		expect(at("/app/s1/reservations/r1?date=2026-12-24")).toBe("/embed/reservations/r1?date=2026-12-24");
		expect(at("/app/s1/reservations/new")).toBe("/embed/reservations/new");
		expect(at("/app/s1/guests/g1")).toBe("/embed/guests/g1");
	});
	it("お客様の一覧は無いので、ひとつ前の画面へ戻る", () => {
		expect(at("/app/s1/guests")).toBe("back");
	});
	it("POS の画面の中に無い画面と、よそのリンクは開かない", () => {
		expect(at("/app/s1/settings/floor")).toBeNull();
		expect(at("/app/s1/inbox")).toBeNull();
		expect(at("/embed/ledger")).toBeNull();
		expect(at("/login")).toBeNull();
	});
});
