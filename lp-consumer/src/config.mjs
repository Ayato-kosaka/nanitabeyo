import { LOCALES } from "./locales.mjs";

/** 一般向けサイトの設定。公開先と導線を変えるときは、ここだけを変更する */
const APP_URL = "https://app.nanitabeyo.net";

export const config = {
	/** 最初に案内する方法。"store" = アプリのストア、"web" = ブラウザ版 */
	primaryCta: "store",
	/** このサイトを公開する URL（末尾の / は付けない）。決まるまでは null。null の間は検索エンジンに登録させない */
	siteUrl: process.env.SITE_URL || null,
	/** 店舗向けサイトの URL。null の間は「飲食店の方へ」を表示しない（開けないリンクを置かない） */
	businessUrl: process.env.BUSINESS_URL || null,
	/** 閲覧の記録の送信先。同じ公開先の /v1 を API へ転送する（firebase.json）。null の間は記録しない */
	eventsUrl: process.env.EVENTS_URL || null,
	appUrl: APP_URL,
	webApp: (locale) => `${APP_URL}/${locale}/search`,
	/** スマートフォンで開くと、その端末のストアへ移動する URL。QR コード（public/qr-store.svg）の中身と同じ */
	storeRedirect: `${APP_URL}/store`,
	appStore: (locale) => `https://apps.apple.com/${locale === "ja-JP" ? "jp" : "us"}/app/id6751139648`,
	googlePlay: (lang) => `https://play.google.com/store/apps/details?id=com.nanitabeyo&hl=${lang}`,
	locales: LOCALES,
};
