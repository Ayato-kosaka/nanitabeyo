/** #2194 客へ送る知らせの種類・言語・差し込み（正本）。DB の CHECK（booking.message_templates）と同じ並び */
export const MESSAGE_KINDS = [
	"confirmed",
	"requested",
	"changed",
	"cancelled",
	"reminder",
	"request_declined",
	"waitlist_open",
	"walk_in_ready",
	"closure",
	"payment_request",
	"fee_charged",
	"thanks",
] as const;
export type MessageKind = (typeof MESSAGE_KINDS)[number];

/** #2267 送信する経路。お客様への通知は、メールだけで送信する */
export const MESSAGE_CHANNELS = ["email"] as const;
export type MessageChannel = (typeof MESSAGE_CHANNELS)[number];

/** 既定の文がある言語。ほかの言語の客には英語で送る */
export const MESSAGE_LANGUAGES = ["ja", "en", "zh-Hant", "zh-Hans", "ko"] as const;
export type MessageLanguage = (typeof MESSAGE_LANGUAGES)[number];

/**
 * 予約の動きから送っている知らせ（文を直せるもの。画面に並べる順）。DB にはほかの種類もあるが、
 * 送る仕組みができるまでは並べない（直したのに何も届かない、を作らない）。
 */
export const EDITABLE_KINDS = [
	"confirmed",
	"requested",
	"request_declined",
	"changed",
	"cancelled",
	"reminder",
	"waitlist_open",
	"walk_in_ready",
] as const satisfies readonly MessageKind[];

/**
 * 差し込み。店の人が文の中で見るので、日本語の名前のまま文に入れる（`{お名前}`）。
 * どの言語の文でも同じ名前を使い、値だけが言語ごとに変わる。
 */
export const PLACEHOLDERS = {
	guest: "お名前",
	store: "店名",
	dateTime: "日時",
	party: "人数",
	course: "コース",
	code: "予約番号",
	details: "予約の内容",
	url: "確認ページ",
	storePhone: "店の電話",
	storeAddress: "店の住所",
	deadline: "締切",
	amount: "金額",
} as const;
export type Placeholder = keyof typeof PLACEHOLDERS;
export type MessageVars = Readonly<Partial<Record<Placeholder, string>>>;

export type MessageText = { subject: string | null; body: string };

/** 客が自分の言語を選ぶ所はアプリごとに書き方が違う（zh-TW・zh_HK・en-US）。文のある 5 つに寄せる */
export function messageLanguageOf(language: string | null | undefined): MessageLanguage {
	const code = (language ?? "ja").toLowerCase().replace("_", "-");
	if (code === "" || code.startsWith("ja")) return "ja";
	if (code.startsWith("ko")) return "ko";
	if (/^zh-(hant|tw|hk|mo)/.test(code)) return "zh-Hant";
	if (code.startsWith("zh")) return "zh-Hans";
	return "en";
}
