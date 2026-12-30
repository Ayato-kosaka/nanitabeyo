import type { LedgerReasonCode } from "@shared/domain/ledger/reasons";

/** 画面で分ける理由。席の数で断ったものは «満席» と «人数に合う席がない» だけを分ける */
const REASONS = {
	web_closed: "web_closed",
	party_out_of_range: "party_out_of_range",
	too_far: "too_far",
	closed_day: "closed_day",
	outside_hours: "outside_hours",
	course_unavailable: "course_unavailable",
	course_cutoff: "course_cutoff",
	course_sold_out: "course_sold_out",
	too_late: "too_late",
	full: "full",
	no_table_for_party: "no_table",
	early_min_party: "no_table",
	arrival_limit: "limits",
	concurrent_limit: "limits",
	kept_for_store: "held",
	private_hire: "held",
	private_hire_conflict: "held",
} as const satisfies Partial<Record<LedgerReasonCode, string>>;

/** reservationStatsMessages の項目名 */
export type DeclinedReasonKey = (typeof REASONS)[keyof typeof REASONS] | "other";
export const declinedReasonKey = (reason: LedgerReasonCode): DeclinedReasonKey =>
	reason in REASONS ? REASONS[reason as keyof typeof REASONS] : "other";
