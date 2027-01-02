import { IMPORT_FIELDS } from "@shared/domain/import";
import type { ImportTarget } from "@shared/contracts/imports";

/** 登録する内容の項目名と、ファイルの列の項目名の対応。ここに無い項目は見本に出さない */
const RECORD_FIELDS: Readonly<Record<string, string>> = {
	nameKana: "name_kana",
	phoneE164: "phone",
	guestPhoneE164: "phone",
	guestEmail: "email",
	isVip: "is_vip",
	isBlocked: "is_blocked",
	importedVisitCount: "visit_count",
	lastVisitOn: "last_visit_on",
	serviceDate: "date",
	startMinute: "time",
	partySize: "party",
	guestRequest: "guest_request",
	staffNote: "staff_note",
};
/** 更新しなかった項目の名前は、見本に出さない項目も含めて示す */
const KEPT_FIELDS: Readonly<Record<string, string>> = {
	...RECORD_FIELDS,
	guestName: "name",
	durationMinutes: "duration",
	childCount: "children",
	courses: "course",
	tableIds: "table",
	billAmount: "bill",
	sourceMedia: "source",
	// 顧客
	firstVisitOn: "first_visit_on",
	marketingOptIn: "marketing_opt_in",
	// 料理
	sectionName: "section",
	nameEn: "name_en",
	descriptionEn: "description_en",
	priceAmount: "price",
	lunchPriceAmount: "lunch_price",
	takeoutPriceAmount: "takeout_price",
	deliveryPriceAmount: "delivery_price",
	priceIncludesTax: "tax",
	priceNote: "price_note",
	isAlcohol: "is_alcohol",
	allergenStatus: "allergen_status",
	mayContain: "may_contain",
	isSignature: "is_signature",
	servingSlots: "serving_slots",
	isPublished: "is_hidden",
};
const find = (target: ImportTarget, id: string) =>
	IMPORT_FIELDS[target].find((definition) => definition.id === id)?.label ?? null;

export const labelOf = (target: ImportTarget, field: string): string | null =>
	find(target, RECORD_FIELDS[field] ?? field);
/** ファイルの列に無い項目（顧客など）は null */
export const keptLabelOf = (target: ImportTarget, field: string): string | null =>
	find(target, KEPT_FIELDS[field] ?? field);
