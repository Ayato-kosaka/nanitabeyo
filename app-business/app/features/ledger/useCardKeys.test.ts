import { expect, it } from "vitest";
import { neighborOf } from "./useCardKeys";

const at = (id: string, left: number, top: number) => ({ id, left, top });
/** 1 段目に 3 件、2 段目は無し、3 段目に 2 件 */
const positions = [at("a1", 0, 0), at("a2", 200, 0), at("a3", 500, 0), at("c1", 180, 96), at("c2", 600, 96)];

it("左右の矢印は、同じ卓の前後の予約へ移る", () => {
	expect(neighborOf(positions, "a1", "right")?.id).toBe("a2");
	expect(neighborOf(positions, "a3", "left")?.id).toBe("a2");
	expect(neighborOf(positions, "a3", "right")).toBeNull();
	expect(neighborOf(positions, "a1", "left")).toBeNull();
});

it("上下の矢印は、予約のある隣の段で時刻が最も近い予約へ移る", () => {
	expect(neighborOf(positions, "a2", "down")?.id).toBe("c1");
	expect(neighborOf(positions, "a3", "down")?.id).toBe("c2");
	expect(neighborOf(positions, "c2", "up")?.id).toBe("a3");
	expect(neighborOf(positions, "c1", "down")).toBeNull();
});

it("表に無い予約からは移らない", () => {
	expect(neighborOf(positions, "gone", "down")).toBeNull();
});
