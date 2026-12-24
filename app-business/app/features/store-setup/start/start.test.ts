import { describe, expect, it } from "vitest";
import { SETUP_STEPS, type SetupStep, type SetupStepState } from "@shared/domain/storeSetup";
import { parsePoint } from "../ops/RequestCard";
import { waitedText } from "../ops/parts";
import { toAmount } from "../page/BasicForm";
import { beforeText } from "../reception/before";
import { hasBadDurations } from "../reception/ReceptionForm";
import { searchKindOf } from "./FindStore";
import { nextScreen } from "./SetupWizard";

const steps = (states: Partial<Record<SetupStep, SetupStepState>>) =>
	SETUP_STEPS.map((step) => ({ step, state: states[step] ?? ("todo" as const) }));

describe("はじめての設定", () => {
	it("次は、いまより後ろのまだの段。後回しにした段は飛ばす", () => {
		expect(nextScreen(steps({ verify: "skipped", agreement: "done" }), "agreement")).toBe("hours");
		expect(nextScreen(steps({ hours: "skipped" }), "agreement")).toBe("seats");
	});
	it("最後まで行ったら残っている段へ戻り、無ければ公開へ", () => {
		const all = Object.fromEntries(SETUP_STEPS.map((step) => [step, "done"])) as Record<SetupStep, SetupStepState>;
		expect(nextScreen(steps({ ...all, hours: "todo" }), "trial")).toBe("hours");
		expect(nextScreen(steps(all), "trial")).toBe("publish");
	});
	it("数字だけなら電話、店名に数字があっても店名", () => {
		expect(searchKindOf("03-0000-0021")).toBe("phone");
		expect(searchKindOf("０３ ００００ ００２１")).toBe("phone");
		expect(searchKindOf("24時間 餃子")).toBe("name");
		expect(searchKindOf("365")).toBe("name");
	});
});
describe("打った字を値にする", () => {
	it("金額は全角・カンマ・円つきでも読み、読めない字は断る", () => {
		expect(["", "１，０００", "3,500円", "約3000", "-1"].map(toAmount)).toEqual([
			null,
			1000,
			3500,
			undefined,
			undefined,
		]);
	});
	it("位置は地図から写した形のまま貼れる", () => {
		expect(parsePoint("(35.6812, 139.7671)")).toEqual({ latitude: 35.6812, longitude: 139.7671 });
		expect(parsePoint("139.7671, 35.6812")).toBeNull();
		expect(parsePoint("渋谷")).toBeNull();
	});
	it("人数の幅の重なりと逆を見つける", () => {
		const row = (minParty: number, maxParty: number) => ({
			minParty,
			maxParty,
			durationMinutes: 120,
			shortMinutes: null,
		});
		expect(hasBadDurations([row(5, 99), row(1, 4)])).toBe(false);
		expect(hasBadDurations([row(1, 4), row(4, 6)])).toBe(true);
		expect(hasBadDurations([row(6, 2)])).toBe(true);
	});
	it("時間を、店の人の言い方にする", () => {
		const t = (key: string, values?: Record<string, unknown>) => `${key}:${values?.n ?? ""}`;
		expect([0, 90, 180, 1440].map((minutes) => beforeText(minutes, t as never))).toEqual([
			"beforeNone:",
			"beforeMinutes:90",
			"beforeHours:3",
			"beforeDays:1",
		]);
		const now = Date.parse("2026-12-24T10:00:00Z");
		expect(waitedText("2026-12-24T09:30:00Z", t as never, now)).toBe("soon:");
		expect(waitedText("2026-12-22T09:00:00Z", t as never, now)).toBe("days:2");
	});
});
