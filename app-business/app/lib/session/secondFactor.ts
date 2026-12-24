import type { SecondFactorEnrollment } from "@shared/contracts/identity";
import { apiFetch } from "../api";
import { createExternalStore, useExternalStore } from "../externalStore";

/**
 * #2197 二段階の確認。
 *
 * 【設計】
 * - Supabase の TOTP は使わない。6 桁が通るたびに «同じ人の、二段階を通していないログイン» が
 *   全部消え、店の人の一般向けアプリがログアウトする（本人には保存した料理が消えたように見える）。
 *   店向けの API が持ち、通ったことは API のセッションに記録される。
 * - 画面は «この操作は 6 桁が要るか» を知らなくてよい。API が断ったときに apiFetch が窓を出し、
 *   通ったら同じ操作を送り直す。画面ごとに書くと、書き忘れた画面だけが «できません» で止まる。
 */
export type { SecondFactorEnrollment };

export const startSecondFactor = () =>
	apiFetch<SecondFactorEnrollment>("/v1/business/me/second-factor", { method: "POST" });
/** 登録の仕上げ。復旧コードはこの 1 回だけ返る */
export const confirmSecondFactor = (code: string) =>
	apiFetch<{ recoveryCodes: string[] }>("/v1/business/me/second-factor/confirm", { method: "POST", body: { code } });
export const verifySecondFactor = (code: string) =>
	apiFetch<void>("/v1/business/me/second-factor/verify", { method: "POST", body: { code } });
export const redeemRecoveryCode = (code: string) =>
	apiFetch<void>("/v1/business/me/second-factor/recover", { method: "POST", body: { code } });

export type SecondFactorStep = "verify" | "setup";
type Request = { step: SecondFactorStep; finish: (isPassed: boolean) => void };
const request = createExternalStore<Request | null>(null);
/** 窓（shell/SecondFactorGate）が読む */
export const useSecondFactorRequest = () => useExternalStore(request);

let hasGate = false;
/** 窓が画面にあることを知らせる。無い画面では待たずに断る（待つと永遠に返らない） */
export function mountSecondFactorGate(): () => void {
	hasGate = true;
	return () => {
		hasGate = false;
		request.get()?.finish(false);
	};
}

let asking: Promise<boolean> | null = null;
/** 6 桁を聞く。通ったら true、やめたら false。同時に何か所から頼まれても、窓は 1 つ */
export function requestSecondFactor(step: SecondFactorStep): Promise<boolean> {
	if (!hasGate) return Promise.resolve(false);
	// 登録の窓が «先に確かめて» と断られたとき。自分が終わるのを自分で待つことになるので、窓の中で伝える
	if (request.get()?.step === "setup") return Promise.resolve(false);
	asking ??= new Promise<boolean>((resolve) => {
		request.set({ step, finish: resolve });
	}).finally(() => {
		asking = null;
		request.set(null);
	});
	return asking;
}
