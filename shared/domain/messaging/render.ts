import { defaultText, shortSms } from "./defaults";
import {
	PLACEHOLDERS,
	type MessageChannel,
	type MessageKind,
	type MessageLanguage,
	type MessageText,
	type MessageVars,
	type Placeholder,
} from "./types";
import { withoutScheme, withoutWeekday } from "./vars";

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

/**
 * 日本語の既定の SMS を 1 通に収める。長い店舗名では、曜日 → 言い回し → URL の https:// の順に省く。
 *
 * 【設計】店舗名・日時・人数・確認ページは省かない。URL は、開ける端末が限られないよう、ほかを省いても収まらないときだけ
 * 短くし、その分だけ文を元に戻す。どれを省いても収まらない長さの店舗名では、省かずに既定の文を 2 通で送信する
 * （省いても費用が変わらないため）。通数は smsSize が、実際に送信する文から数える
 */
function fitSms(kind: MessageKind, standard: string, vars: MessageVars): string {
	const texts = [vars, withoutScheme(vars)].flatMap((values) => [
		fill(standard, values),
		fill(standard, withoutWeekday(values)),
		fill(shortSms(kind), withoutWeekday(values)),
	]);
	return texts.find((text) => smsSize(text).segments <= 1) ?? texts[0]!;
}

/** @param custom 店が直した文。無ければ既定の文 */
export function renderMessage(
	input: { kind: MessageKind; channel: MessageChannel; language: MessageLanguage },
	vars: MessageVars,
	custom?: Partial<MessageText> | null,
): MessageText {
	const base = defaultText(input.kind, input.channel, input.language);
	const subject = custom?.subject?.trim() || base.subject;
	const body = custom?.body?.trim() || base.body;
	// 既定の文と同じ文は «直していない» と数える（API の保存と同じ）。店舗が直した文は、長くてもそのまま送信する
	const isFitted = input.channel === "sms" && input.language === "ja" && body === base.body;
	return {
		// 件名に改行が入ると、メールの見出しが壊れる
		subject: input.channel === "email" && subject ? fill(subject, vars).replace(/\s+/g, " ") : null,
		body: isFitted ? fitSms(input.kind, body, vars) : fill(body, vars),
	};
}

/**
 * 半角の英数字と一部の記号（GSM 03.38）。この文字だけの SMS は 1 通 160 字、
 * 日本語など、ほかの文字が 1 字でも入った SMS は、全体が 1 通 70 字になる
 */
const GSM = /^[@£$¥èéùìòÇ\nØø\rÅåΔ_ΦΓΛΩΠΨΣΘΞÆæßÉ !"#¤%&'()*+,\-./0-9:;<=>?¡A-ZÄÖÑÜ§¿a-zäöñüà^{}\\[~\]|€]*$/;
const GSM_DOUBLE = /[\^{}\\[~\]|€]/g;

export type SmsSize = {
	/** 文字数。改行は 1 字、絵文字は 2 字以上、英数字だけの SMS の {}[]~|\^€ は 2 字 */
	length: number;
	/** 送信される通数。費用は通数に応じて発生する */
	segments: number;
	/** いまの通数に収まる文字数の上限。超えると 1 通増える */
	limit: number;
	/** 1 通に収まる文字数の上限（70 字、英数字だけなら 160 字） */
	single: number;
};

/**
 * SMS の文字数と通数。
 *
 * 【設計】#2267 送信サービスの数え方と一致させる。1 通に収まる SMS は 70 字（英数字だけなら 160 字）、
 * 収まらない SMS は、連結の情報に 6 バイトを使うため 1 通あたり 67 字（同 153 字）で区切られる。
 * 送信後に届く実際の通数は booking.messages.segments に記録し、差があればログに残す。
 */
export function smsSize(text: string): SmsSize {
	const isGsm = GSM.test(text);
	const length = isGsm ? text.length + (text.match(GSM_DOUBLE)?.length ?? 0) : text.length;
	const [single, multi] = isGsm ? [160, 153] : [70, 67];
	const segments = length === 0 ? 0 : length <= single ? 1 : Math.ceil(length / multi);
	return { length, segments, limit: segments <= 1 ? single : segments * multi, single };
}
