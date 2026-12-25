import en from "./messages/en-US.mjs";
import ja from "./messages/ja-JP.mjs";

/**
 * #2194 アプリの表示言語（app-expo/locales）と、このサイトのページの対応。
 *
 * 【設計】messages がある言語だけページを作る。無い言語は、サイトの中では案内だけを出し、アプリのブラウザ版へ移動する。
 * 言語を足すときは messages/<言語>.mjs を作り、ここで読み込む。ほかの変更は要らない
 * （言語の切り替え・hreflang・sitemap.xml・画面の画像の選択は、この表から決まる）。
 * 名前は、その言語を読む人が見つけられるよう、その言語で書く。
 */
export const LOCALES = [
	{ locale: "ja-JP", lang: "ja", path: "/", name: "日本語", messages: ja },
	{ locale: "en-US", lang: "en", path: "/en/", name: "English", messages: en },
	{ locale: "fr-FR", lang: "fr", path: "/fr/", name: "Français" },
	{ locale: "zh-CN", lang: "zh-Hans", path: "/zh/", name: "简体中文" },
	{ locale: "ko-KR", lang: "ko", path: "/ko/", name: "한국어" },
	{ locale: "es-ES", lang: "es", path: "/es/", name: "Español" },
	{ locale: "ar-SA", lang: "ar", path: "/ar/", name: "العربية", dir: "rtl" },
	{ locale: "hi-IN", lang: "hi", path: "/hi/", name: "हिन्दी" },
];
/** 言語の設定がどのページにも合わない人へ案内するページ（hreflang の x-default） */
export const FALLBACK_LOCALE = "en-US";
