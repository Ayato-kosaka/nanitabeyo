import { describe, expect, it } from "vitest";
import { mountSecondFactorGate, requestSecondFactor, resolveNextPath } from ".";

describe("ログインのあとに戻る先", () => {
	it.each(["/app/abc/ledger?date=2026-12-24", "/app", "/invite/xyz", "/ops", "/account/password"])(
		"%s へ戻す",
		(next) => expect(resolveNextPath(next)).toBe(next),
	);
	it.each(["//evil.example", "/\\evil.example", "https://evil.example", "/\t/evil.example", "/features", "", null])(
		"%s へは行かない",
		(next) => expect(resolveNextPath(next)).toBe("/app"),
	);
});

describe("6 桁を聞く窓", () => {
	it("窓の無い画面では待たずに断る", async () => {
		await expect(requestSecondFactor("verify")).resolves.toBe(false);
	});
	it("同時に頼まれても 1 つの答えを分け合い、画面を離れたら断る", async () => {
		const unmount = mountSecondFactorGate();
		const both = Promise.all([requestSecondFactor("verify"), requestSecondFactor("verify")]);
		unmount();
		await expect(both).resolves.toEqual([false, false]);
	});
	it("登録の窓の中から «先に確かめて» と断られても、固まらない", async () => {
		const unmount = mountSecondFactorGate();
		const setup = requestSecondFactor("setup");
		await expect(requestSecondFactor("verify")).resolves.toBe(false);
		unmount();
		await expect(setup).resolves.toBe(false);
	});
});
