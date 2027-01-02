import { describe, expect, it } from "vitest";
import { INBOX_KINDS, type InboxItem, type LedgerState } from "@shared/domain/ledger/types";
import { demoLedger } from "../../offline/demo/seed";
import { entriesFromLedger, entryFromLedger, isCallItem, isCallKind, kindOf, SECTIONS, withLocal } from "./sections";

const nowMs = Date.parse("2026-12-24T10:00:00Z");
const base = demoLedger("standard", { serviceDate: "2026-12-24", nowMs });
const row = Object.values(base.reservations).find((other) => other.guestName && other.status === "confirmed")!;
const item = (id: string, input: Partial<InboxItem> = {}): InboxItem => ({
	id,
	kind: "new",
	reservationId: row.id,
	payload: {},
	status: "open",
	handledBy: null,
	handledName: null,
	handledMs: null,
	createdMs: nowMs,
	...input,
});
const withItems = (...items: InboxItem[]): LedgerState => ({
	...base,
	inbox: Object.fromEntries(items.map((each) => [each.id, each])),
});

describe("受付管理の区分", () => {
	it("どの種類も、ちょうど 1 つの区分に入る（種類を足して入れ忘れると、画面に出ないまま数だけ増える）", () => {
		expect(Object.values(SECTIONS).flat().sort()).toEqual([...INBOX_KINDS].sort());
	});

	it("端末の台帳からは、新しい順に、頼んだ種類だけを組み立てる", () => {
		const state = withItems(
			item("a", { createdMs: nowMs - 2 }),
			item("b", { createdMs: nowMs - 1 }),
			item("c", { kind: "request" }),
			item("d", { status: "done", handledMs: nowMs }),
		);
		expect(entriesFromLedger(state, "open", ["new"]).map(({ id }) => id)).toEqual(["b", "a"]);
		expect(entriesFromLedger(state, "done", null).map(({ id }) => id)).toEqual(["d"]);
	});

	it("#2267 メールアドレスが無いだけの通知は、«未達» と区別し、電話での連絡として表示する", () => {
		const noticeOf = (reason: string) =>
			kindOf({ kind: "delivery_failed", payload: { code: "call_guest", messageKind: "changed", reason } });
		expect(noticeOf("no_contact")).toBe("call_guest");
		expect(noticeOf("address_unknown")).toBe("delivery_failed");
		expect(
			[noticeOf("no_contact"), noticeOf("address_unknown"), "payment"].map((kind) => isCallKind(kind as never)),
		).toEqual([true, true, false]);
	});

	it("#2267 アプリ内通知で知らせた通知の未達は、電話での連絡に数えない", () => {
		const itemOf = (code: string) =>
			({ kind: "delivery_failed", payload: { code, messageKind: "changed", reason: "address_unknown" } }) as const;
		expect(kindOf(itemOf("check_contact"))).toBe("delivery_failed");
		expect(["call_guest", "check_contact"].map((code) => isCallItem(itemOf(code)))).toEqual([true, false]);
	});

	it("#2368 折り返し連絡として受けた予約は、電話での連絡として表示する", () => {
		const callback = { kind: "delivery_failed", payload: { code: "callback" } } as const;
		expect([kindOf(callback), isCallItem(callback)]).toEqual(["call_guest", true]);
	});

	it("対になる予約は、自分を除いて並べる。端末に無い予約は、中身を空にして残す", () => {
		const entry = entryFromLedger(
			withItems(),
			item("a", { reservationId: "ほかの日の予約", payload: { reservationIds: ["ほかの日の予約", row.id] } }),
		);
		expect(entry.reservation).toBeNull();
		expect(entry.others.map(({ id }) => id)).toEqual([row.id]);
	});

	it("この端末で済ませた分は、サーバーの答えを待たずに済みになる", () => {
		const entry = entryFromLedger(base, item("a"));
		const local = withItems(item("a", { status: "done", handledName: "佐藤", handledMs: nowMs }));
		expect(withLocal(entry, [base])).toMatchObject({ status: "open" });
		expect(withLocal(entry, [base, local])).toMatchObject({ status: "done", handledName: "佐藤" });
	});
});
