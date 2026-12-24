import { apiFetch } from "../api";

/**
 * #2197 二段階の確認。
 *
 * 【設計】Supabase の TOTP は使わない。6 桁が通るたびに «同じ人の、二段階を通していないログイン» が
 * 全部消え、店の人の一般向けアプリがログアウトする（本人には保存した料理が消えたように見える）。
 * 店向けの API が持ち、通ったことは API のセッションに記録される。
 */
export type SecondFactorEnrollment = { uri: string; secret: string };

export const startSecondFactor = () =>
	apiFetch<SecondFactorEnrollment>("/v1/business/me/second-factor", { method: "POST" });
/** 登録の仕上げ。復旧コードはこの 1 回だけ返る */
export const confirmSecondFactor = (code: string) =>
	apiFetch<{ recoveryCodes: string[] }>("/v1/business/me/second-factor/confirm", { method: "POST", body: { code } });
export const verifySecondFactor = (code: string) =>
	apiFetch<void>("/v1/business/me/second-factor/verify", { method: "POST", body: { code } });
export const redeemRecoveryCode = (code: string) =>
	apiFetch<void>("/v1/business/me/second-factor/recover", { method: "POST", body: { code } });
