import { defaultText } from "./defaults";
import {
	PLACEHOLDERS,
	type MessageChannel,
	type MessageKind,
	type MessageLanguage,
	type MessageText,
	type MessageVars,
	type Placeholder,
} from "./types";

/**
 * #2194 文に値を差し込む・店が直した文を確かめる。画面の見本と、実際に送る文が同じ関数を通る
 * （見本と違うものが客に届かないように）。
 */
const KEY_BY_NAME = new Map<string, Placeholder>(
	(Object.entries(PLACEHOLDERS) as [Placeholder, string][]).map(([key, name]) => [name, key]),
);
const TOKEN = /\{([^{}\n]{1,20})\}/g;

export const tokenOf = (placeholder: Placeholder) => `{${PLACEHOLDERS[placeholder]}}`;

/** 無いと客が困る差し込み。店が文から消すと保存できない */
const REQUIRED: Readonly<Partial<Record<MessageKind, readonly Placeholder[]>>> = {
	confirmed: ["url"],
	requested: ["url"],
	changed: ["url"],
	reminder: ["url"],
	waitlist_open: ["url", "deadline"],
	payment_request: ["url"],
	fee_charged: ["amount"],
};
export const requiredPlaceholders = (kind: MessageKind): readonly Placeholder[] => REQUIRED[kind] ?? [];

/** その種類の文で使える差し込み。使えないものを選ばせない（値が無く、空のまま送られる） */
export function placeholdersFor(kind: MessageKind): readonly Placeholder[] {
	const always: Placeholder[] = ["guest", "store", "storePhone", "storeAddress"];
	if (kind === "walk_in_ready") return [...always, "party"];
	const booking: Placeholder[] = ["dateTime", "party", "course", "code", "details", "url"];
	if (kind === "waitlist_open") return [...always, "dateTime", "party", "url", "deadline"];
	if (kind === "fee_charged") return [...always, ...booking, "amount"];
	return [...always, ...booking];
}

export type TextProblem =
	| { code: "empty"; field: "subject" | "body" }
	| { code: "too_long"; field: "subject" | "body"; max: number }
	| { code: "missing"; placeholder: Placeholder }
	| { code: "unknown"; name: string };

export const MAX_SUBJECT = 200;
export const MAX_BODY = 4000;
/** SMS を長くすると、分かれて届いて順番が入れ替わる（費用も通数ぶん掛かる） */
export const MAX_SMS = 400;

/** 店が直した文を保存してよいか。画面と API の両方がこれで見る */
export function checkText(kind: MessageKind, channel: MessageChannel, text: MessageText): TextProblem[] {
	const problems: TextProblem[] = [];
	const subject = text.subject?.trim() ?? "";
	const body = text.body.trim();
	if (channel === "email" && subject === "") problems.push({ code: "empty", field: "subject" });
	if (body === "") problems.push({ code: "empty", field: "body" });
	if (subject.length > MAX_SUBJECT) problems.push({ code: "too_long", field: "subject", max: MAX_SUBJECT });
	const max = channel === "sms" ? MAX_SMS : MAX_BODY;
	if (body.length > max) problems.push({ code: "too_long", field: "body", max });
	const used = new Set<Placeholder>();
	const allowed = placeholdersFor(kind);
	for (const [, name] of `${subject}\n${body}`.matchAll(TOKEN)) {
		const key = KEY_BY_NAME.get(name!);
		if (key && allowed.includes(key)) used.add(key);
		else if (!problems.some((problem) => problem.code === "unknown" && problem.name === name)) {
			problems.push({ code: "unknown", name: name! });
		}
	}
	if (body !== "") {
		for (const placeholder of requiredPlaceholders(kind)) {
			// 件名にだけ入っていても、押せる所が無い
			if (!body.includes(tokenOf(placeholder))) problems.push({ code: "missing", placeholder });
		}
	}
	return problems;
}

function fill(template: string, vars: MessageVars): string {
	return (
		template
			.replace(TOKEN, (whole, name: string) => {
				const key = KEY_BY_NAME.get(name);
				return key ? (vars[key] ?? "") : whole;
			})
			// 値の無い差し込み（住所を登録していない店など）だけの行を残さない
			.replace(/[ \t]+$/gm, "")
			.replace(/\n{3,}/g, "\n\n")
			.trim()
	);
}

/** @param custom 店が直した文。無ければ既定の文 */
export function renderMessage(
	input: { kind: MessageKind; channel: MessageChannel; language: MessageLanguage },
	vars: MessageVars,
	custom?: Partial<MessageText> | null,
): MessageText {
	const base = defaultText(input.kind, input.channel, input.language);
	const subject = custom?.subject?.trim() || base.subject;
	return {
		// 件名に改行が入ると、メールの見出しが壊れる
		subject: input.channel === "email" && subject ? fill(subject, vars).replace(/\s+/g, " ") : null,
		body: fill(custom?.body?.trim() || base.body, vars),
	};
}

/** SMS の基本の字（1 通 160 字）。1 字でも外れると、全部が 1 通 70 字の数え方になる */
const GSM = /^[@£$¥èéùìòÇ\nØø\rÅåΔ_ΦΓΛΩΠΨΣΘΞÆæßÉ !"#¤%&'()*+,\-./0-9:;<=>?¡A-ZÄÖÑÜ§¿a-zäöñüà^{}\\[~\]|€]*$/;
const GSM_DOUBLE = /[\^{}\\[~\]|€]/g;

/** SMS が何通に分かれるか（費用は通数ぶん） */
export function smsSize(text: string): { length: number; segments: number } {
	const isGsm = GSM.test(text);
	const length = isGsm ? text.length + (text.match(GSM_DOUBLE)?.length ?? 0) : text.length;
	const [single, multi] = isGsm ? [160, 153] : [70, 67];
	return { length, segments: length === 0 ? 0 : length <= single ? 1 : Math.ceil(length / multi) };
}
