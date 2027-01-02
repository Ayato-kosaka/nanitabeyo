import assert from "node:assert/strict";
import { test } from "node:test";
import { GUEST_PROFILE_FIELDS, hiddenFieldsOf, RESERVATION_GUEST_FIELDS } from "../guestFields";

test("権限のない項目だけを、閲覧も変更もできない項目として返す", () => {
	assert.deepEqual(hiddenFieldsOf(RESERVATION_GUEST_FIELDS, new Set(["guest:read", "guest:read_contact"])), [
		"allergies",
		"guestRequest",
		"staffNote",
		"answers",
		"riskFlags",
	]);
	assert.deepEqual(hiddenFieldsOf(RESERVATION_GUEST_FIELDS, new Set(["guest:read", "guest:read_sensitive"])), [
		"guestPhoneE164",
		"guestEmail",
	]);
	assert.deepEqual(hiddenFieldsOf(GUEST_PROFILE_FIELDS, new Set(["guest:read_contact", "guest:read_sensitive"])), []);
});
