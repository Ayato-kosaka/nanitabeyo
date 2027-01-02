import { describe, expect, it } from "vitest";
import { ApiError } from "../../lib/api";
import { failureAfter, failureText } from "./failure";
import { failureMessages } from "./messages";

const t = (key: keyof (typeof failureMessages)["ja"], values: Record<string, string | number> = {}) =>
	failureMessages.ja[key].replace(/\{(\w+)\}/g, (_, name: string) => String(values[name]));
const errorOf = (kind: ApiError["kind"], code: string | null = null) => new ApiError({ kind, code });
const FAILED = "鶏の唐揚げを保存できませんでした。";

describe("できなかった操作に続ける文", () => {
	it("接続と通信の失敗では、保存できなかったことを繰り返さず、次に行うことだけを続ける", () => {
		expect(failureAfter(FAILED, errorOf("offline"), t)).toBe(
			`${FAILED}インターネットへの接続を確認して、再度お試しください。`,
		);
		for (const error of [errorOf("server"), errorOf("timeout"), new Error("unknown")])
			expect(failureAfter(FAILED, error, t)).toBe(`${FAILED}しばらくしてから、再度お試しください。`);
	});
	it("理由が分かる失敗では、その理由を続ける", () => {
		for (const error of [errorOf("forbidden"), errorOf("conflict", "MENU_NEEDS_CATEGORY")])
			expect(failureAfter(FAILED, error, t)).toBe(`${FAILED}${failureText(error, t)}。`);
	});
});
