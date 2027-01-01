import type { StoreReport } from "@shared/contracts/voices";
import { describe, expect, it } from "vitest";
import { groupReports, isReportedAgain } from "./reportState";

const DAY_MS = 86_400_000;
const NOW = 1_800_000_000_000;
const report = (id: string, values: Partial<StoreReport> = {}): StoreReport => ({
	id,
	field: "opening_hours",
	proposedValue: null,
	answeredName: null,
	currentValue: null,
	answer: null,
	answeredMs: null,
	createdMs: NOW,
	answerByMs: NOW,
	status: "pending",
	...values,
});

describe("isReportedAgain", () => {
	const disputed = (daysAgo: number, values: Partial<StoreReport> = {}) =>
		report("before", { answer: "disputed", answeredMs: NOW - daysAgo * DAY_MS, status: "rejected", ...values });

	it("同じ項目を「現在の情報が正しい」と回答してから 90 日以内の連絡だけを、再び届いた連絡とする", () => {
		expect(isReportedAgain(report("now"), [report("now"), disputed(89)])).toBe(true);
		expect(isReportedAgain(report("now"), [disputed(90)])).toBe(false);
		expect(isReportedAgain(report("now"), [disputed(-1)])).toBe(false);
	});

	it("ほかの項目の回答と、修正したという回答は数えない", () => {
		expect(isReportedAgain(report("now"), [disputed(1, { field: "menu" })])).toBe(false);
		expect(isReportedAgain(report("now"), [disputed(1, { answer: "accepted" })])).toBe(false);
	});
});

it("店舗の回答の前に運営が完了にした依頼も、どれかの一覧に必ず入る", () => {
	const all = [
		report("waiting"),
		report("answered", { answer: "accepted", status: "pending" }),
		report("settled", { status: "actioned" }),
		report("refused", { status: "rejected" }),
	];
	const groups = groupReports(all);
	expect(groups.waiting.map(({ id }) => id)).toEqual(["waiting"]);
	expect(groups.answered.map(({ id }) => id)).toEqual(["answered"]);
	expect(groups.settled.map(({ id }) => id)).toEqual(["settled", "refused"]);
});
