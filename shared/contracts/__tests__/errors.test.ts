import test from "node:test";
import assert from "node:assert/strict";
import { errorBodySchema } from "../common";
import {
	API_ERROR_STATUS,
	GUEST_REASONS,
	MUTATION_CODES,
	guestReasonOf,
	isApiErrorCode,
	ledgerError,
	type ErrorBody,
} from "../errors";
import { LEDGER_REASON_CODES, type LedgerReason } from "../../domain/ledger/reasons";

test("口の失敗は大文字、台帳の理由は小文字。同じ名前を 2 つの意味で使わない", () => {
	for (const [code, status] of Object.entries(API_ERROR_STATUS)) {
		assert.match(code, /^[A-Z][A-Z0-9_]+$/);
		assert.ok(status >= 400 && status < 600, code);
	}
	for (const code of MUTATION_CODES) assert.match(code, /^[a-z][a-z0-9_]+$/);
	assert.equal(new Set(MUTATION_CODES).size, MUTATION_CODES.length);
	assert.deepEqual(
		[isApiErrorCode("NOT_FOUND"), isApiErrorCode("full"), isApiErrorCode("toString"), isApiErrorCode(1)],
		[true, false, false, false],
	);
});

test("台帳が断った理由は、超えられるかを付けて返す", () => {
	const reason = { code: "table_required", details: {}, canOverride: true } as LedgerReason;
	const { status, body } = ledgerError(reason);
	assert.deepEqual(
		[status, body],
		[409, { code: "table_required", message: "table_required", details: { canOverride: true } }],
	);
	assert.equal(
		ledgerError({ code: "not_found", details: { entity: "reservation", id: "x" }, canOverride: false }).status,
		404,
	);
	assert.equal(ledgerError({ code: "invalid_input", details: { field: "x" }, canOverride: false }).status, 422);
	const parsed: ErrorBody<string> = errorBodySchema.parse(JSON.parse(JSON.stringify(body)));
	assert.equal(parsed.code, "table_required");
});

test("客には、店の中の事情を言わない", () => {
	assert.deepEqual(
		(["private_hire", "kept_for_store", "arrival_limit", "table_occupied"] as const).map(guestReasonOf),
		["full", "full", "full", "full"],
	);
	assert.deepEqual(
		[guestReasonOf("too_late"), guestReasonOf("media_owned"), guestReasonOf("batch_changed")],
		["too_late", "unavailable", "unavailable"],
	);
	for (const code of LEDGER_REASON_CODES) assert.ok(GUEST_REASONS.includes(guestReasonOf(code)));
});
