import { describe, expect, it } from "vitest";
import { isAppOnly, isNotDelivered } from "./MessageStatus";
import {
	failedMessageOf,
	isAppGuestOf,
	isCallNeeded,
	isSendable,
	isWithoutEmail,
	nextStepOf,
	resendKindOf,
} from "./resendable";

describe("通知の再送信", () => {
	const nowMs = Date.parse("2026-12-24T18:00:00+09:00");
	it("来店前の、承認待ち・確定・取消の予約だけに送信する（API と同じ条件）", () => {
		const startMs = nowMs + 1;
		expect(
			(["requested", "confirmed", "cancelled", "seated", "no_show"] as const).filter((status) =>
				isSendable({ status, startMs }, nowMs),
			),
		).toEqual(["requested", "confirmed", "cancelled"]);
		expect(isSendable({ status: "confirmed", startMs: nowMs }, nowMs)).toBe(false);
	});
	it("未達のときの対応は、実際に操作できるものだけを案内する", () => {
		expect(nextStepOf(true, true)).toBe("failedCallOrFix");
		expect(nextStepOf(true, false)).toBe("failedCall");
		expect(nextStepOf(false, true)).toBe("failedFix");
		expect(nextStepOf(false, false)).toBe("failedNone");
	});
	it("#2267 メールアドレスの登録が無い予約では、電話での連絡を案内する。サイト・取り込み・店頭の予約は対象にしない", () => {
		const phone = { source: "phone", guestEmail: null } as const;
		expect(isWithoutEmail(phone, null, true)).toBe(true);
		expect(isWithoutEmail({ ...phone, guestEmail: "a@example.com" }, null, true)).toBe(false);
		for (const source of ["site_controller", "import", "walk_in"] as const) {
			expect(isWithoutEmail({ ...phone, source }, null, true)).toBe(false);
		}
		// 連絡先を閲覧する権限が無い人には、メールアドレスが常に空で届く。送信の記録で判断する
		expect(isWithoutEmail(phone, null, false)).toBe(false);
		expect(isWithoutEmail(phone, { error: "address_unknown" }, false)).toBe(false);
		expect(isWithoutEmail(phone, { error: "no_contact" }, false)).toBe(true);
	});
	it("#2267 アプリ内通知で知らせる予約と、店舗の承認を待つ予約には、電話での連絡を案内しない", () => {
		const row = { source: "store_page", guestEmail: null, status: "confirmed" } as const;
		const last = { error: "no_contact" } as const;
		for (const canRead of [true, false]) {
			expect(isCallNeeded(row, last, canRead, false)).toBe(true);
			expect(isCallNeeded(row, last, canRead, true)).toBe(false);
			// API の値がまだ無い間は、アプリの予約の可能性があるため案内しない
			expect(isCallNeeded(row, last, canRead, undefined)).toBe(false);
			expect(isCallNeeded({ ...row, status: "requested" }, last, canRead, false)).toBe(false);
		}
	});
	it("#2267 アプリの予約かは API の値で判断する。電話・店頭で受けた予約は、値が無くても分かる", () => {
		expect([true, false, undefined].map((value) => isAppGuestOf({ source: "store_site" }, value))).toEqual([
			true,
			false,
			null,
		]);
		expect(isAppGuestOf({ source: "phone" }, undefined)).toBe(false);
		expect(isCallNeeded({ source: "phone", guestEmail: null, status: "confirmed" }, null, true, undefined)).toBe(true);
	});
	it("#2267 アプリ内通知で知らせた予約でも、メールの未達は «未達» とし、宛先の修正だけを案内する", () => {
		expect(isNotDelivered({ status: "skipped", isToldInApp: true })).toBe(false);
		expect(isNotDelivered({ status: "bounced", isToldInApp: true })).toBe(true);
		expect(nextStepOf(true, true, true)).toBe("failedInAppFix");
		expect(nextStepOf(true, false, true)).toBe("failedInApp");
		expect(failedMessageOf({ code: "check_contact", messageKind: "changed" })).toMatchObject({ isToldInApp: true });
		expect(failedMessageOf({ code: "call_guest", messageKind: "changed" })).toMatchObject({ isToldInApp: false });
		expect(isNotDelivered({ status: "bounced", isToldInApp: false })).toBe(true);
		expect(isAppOnly({ error: "no_contact", isToldInApp: true })).toBe(true);
		expect(isAppOnly({ error: "address_unknown", isToldInApp: true })).toBe(false);
	});
	it("種類を指定するのは、予約の状態から決まらない来店前の確認だけ", () => {
		expect(resendKindOf("reminder")).toEqual({ kind: "reminder" });
		expect(resendKindOf("changed")).toEqual({});
	});
});
