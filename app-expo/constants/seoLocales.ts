import { Env } from "@/constants/Env";
import type { SeoData } from "@/contexts/SeoContext";
import {
	DEFAULT_PUBLIC_LOCALE,
	PUBLIC_LOCALES,
	isPublicLocale,
	resolvePublicLocale,
	toOgLocale,
	type PublicLocale,
} from "@shared/api/v1/constants/publicLocales";

/**
 * SEO用の公開ロケール定義
 *
 * I18N_SUPPORTED_LOCALES には alias（en, en-NZ, ja, fr 等）が含まれるが、
 * SEO用途（hreflang/canonical/og:locale）では URL prefix と完全一致する
 * ロケールのみを使用する。
 *
 * URL 設計: https://app.nanitabeyo.net/{locale}/...
 * 例: /ja-JP/posts/123, /en-US/posts/123
 *
 * ⚠️ #721 ロケール一覧そのものは `shared/api/v1/constants/publicLocales.ts` へ移した。
 * 共有リンク（`/s/:token`）の `preview_locale` を **API 側で validation する**必要があり、
 * api は app-expo を import できないため。ここは app 側の import パスを変えないための
 * 再 export と、app 固有の SEO 文言だけを持つ。
 * **一覧をこのファイルへ複製し直さないこと**（#281 で sitemap 生成器が 2 本になった事故と同型）。
 */
export { PUBLIC_LOCALES, DEFAULT_PUBLIC_LOCALE, isPublicLocale, resolvePublicLocale, toOgLocale };
export type { PublicLocale };

const WEB_BASE_URL = Env.WEB_BASE_URL;

export const SITE_NAME_BY_PUBLIC_LOCALE: Record<PublicLocale, string> = {
	"ja-JP": "なに食べよ",
	"en-US": "CraveCatch",
	"fr-FR": "CraveCatch",
	"zh-CN": "CraveCatch",
	"ar-SA": "CraveCatch",
	"ko-KR": "CraveCatch",
	"es-ES": "CraveCatch",
	"hi-IN": "CraveCatch",
};

/**
 * #2194 【設計】ここに書いてよいのは «いま動いている機能» だけ。
 *
 * 検索結果と共有カードは、アプリを開く前の人が最初に読む約束である。以前は 8 言語とも
 * 「気分を入力すると AI が提案」と書いてあったが、気分の自由入力も AI の応答も無い
 * （やらないと決めている: docs/product/README.md）。
 * 実際の流れ — 料理の写真を 1 枚選ぶ → 近くの店が出る / 友達と投票できる / 無料 / 日本国内だけ — を書く。
 *
 * `imageAlt` は絵に写っているものの説明。絵は `scripts/og/build.mjs` が焼くので、
 * 見出しを変えるときは同じ PR で両方を直す。
 */
export const DEFAULT_SEO_BY_PUBLIC_LOCALE: Record<PublicLocale, SeoData> = {
	"ja-JP": {
		title: "なに食べよ｜食べたい料理から、今日の店が決まるアプリ",
		description:
			"食べたい料理の写真を 1 枚選ぶと、近くの店が出てきます。友達と投票して決めることもできます。無料、日本国内のお店に対応。",
		image: `${WEB_BASE_URL}/og/ja-JP.jpg`,
		imageAlt: "なに食べよ 比べる前に、今日の店が決まる。右側は、場所・時間帯・だれと行くかを選ぶアプリの画面。",
		siteName: SITE_NAME_BY_PUBLIC_LOCALE["ja-JP"],
	},
	"en-US": {
		title: "CraveCatch | Pick a dish, find where to eat in Japan",
		description:
			"Choose one dish photo that looks good and see restaurants nearby that serve it. You can also vote with friends. Free, for restaurants in Japan.",
		image: `${WEB_BASE_URL}/og/en-US.jpg`,
		imageAlt:
			"CraveCatch. Skip the comparing, just pick a dish. Next to it, the app screen for choosing a place, a time and who you are eating with.",
		siteName: SITE_NAME_BY_PUBLIC_LOCALE["en-US"],
	},
	"fr-FR": {
		title: "CraveCatch | Un plat vous tente ? Trouvez où le manger au Japon",
		description:
			"Choisissez la photo d’un plat qui vous fait envie : l’application affiche les restaurants proches qui le servent. Vous pouvez aussi voter entre amis. Gratuit, pour les restaurants au Japon.",
		image: `${WEB_BASE_URL}/og/fr-FR.jpg`,
		imageAlt:
			"CraveCatch. Choisissez un plat, pas une liste. À côté, l’écran de l’application où l’on indique le lieu, le moment et avec qui l’on mange.",
		siteName: SITE_NAME_BY_PUBLIC_LOCALE["fr-FR"],
	},
	"zh-CN": {
		title: "CraveCatch｜先选想吃的菜，再找日本的餐厅",
		description: "选一张想吃的菜品照片，就会显示附近的餐厅。也可以和朋友投票决定。免费使用，仅支持日本国内的餐厅。",
		image: `${WEB_BASE_URL}/og/zh-CN.jpg`,
		imageAlt: "CraveCatch 不用反复比较，先选想吃的菜。旁边是选择地点、时段和同行的人的应用画面。",
		siteName: SITE_NAME_BY_PUBLIC_LOCALE["zh-CN"],
	},
	"ar-SA": {
		title: "CraveCatch | اختر طبقًا واعثر على مطعم في اليابان",
		description:
			"اختر صورة الطبق الذي تشتهيه لتظهر لك المطاعم القريبة التي تقدّمه. يمكنك أيضًا التصويت مع أصدقائك. مجاني، ويشمل المطاعم داخل اليابان.",
		image: `${WEB_BASE_URL}/og/ar-SA.jpg`,
		imageAlt: "CraveCatch. اختر طبقًا بدل مقارنة المطاعم. وبجانبه شاشة التطبيق لاختيار المكان والوقت ومن سيأكل معك.",
		siteName: SITE_NAME_BY_PUBLIC_LOCALE["ar-SA"],
	},
	"ko-KR": {
		title: "CraveCatch | 먹고 싶은 요리로 찾는 일본 식당",
		description:
			"먹고 싶은 요리 사진을 한 장 고르면 가까운 식당이 나옵니다. 친구들과 투표해서 정할 수도 있어요. 무료이며, 일본 내 식당을 지원합니다.",
		image: `${WEB_BASE_URL}/og/ko-KR.jpg`,
		imageAlt: "CraveCatch 비교는 그만, 먹고 싶은 요리부터. 옆에는 장소와 시간대, 함께 갈 사람을 고르는 앱 화면.",
		siteName: SITE_NAME_BY_PUBLIC_LOCALE["ko-KR"],
	},
	"es-ES": {
		title: "CraveCatch | Elige un plato y encuentra dónde comerlo en Japón",
		description:
			"Elige la foto del plato que te apetece y verás restaurantes cercanos que lo sirven. También puedes votar con tus amigos. Gratis, para restaurantes en Japón.",
		image: `${WEB_BASE_URL}/og/es-ES.jpg`,
		imageAlt:
			"CraveCatch. Elige un plato, no una lista. Al lado, la pantalla de la app para indicar el lugar, la hora y con quién vas a comer.",
		siteName: SITE_NAME_BY_PUBLIC_LOCALE["es-ES"],
	},
	"hi-IN": {
		title: "CraveCatch | डिश चुनें, जापान में रेस्टोरेंट पाएँ",
		description:
			"जो डिश खाने का मन हो उसकी एक फ़ोटो चुनें, और आस-पास के रेस्टोरेंट दिख जाएँगे। दोस्तों के साथ वोट करके भी तय कर सकते हैं। मुफ़्त, जापान के रेस्टोरेंट के लिए।",
		image: `${WEB_BASE_URL}/og/hi-IN.jpg`,
		imageAlt:
			"CraveCatch. तुलना छोड़ें, बस एक डिश चुनें। साथ में ऐप की वह स्क्रीन जहाँ जगह, समय और किसके साथ जाना है चुनते हैं।",
		siteName: SITE_NAME_BY_PUBLIC_LOCALE["hi-IN"],
	},
};

/**
 * 🗳 友達投票の共有 URL 用の静的 SEO。
 *
 * ## なぜ «別立て» が要るのか（実機フィードバック）
 * 投票の共有 URL は `[shareToken]` が動的セグメントなので prerender で内容を差し込めず、
 * `DEFAULT_SEO_BY_PUBLIC_LOCALE`（アプリ全体の紹介文）がそのまま OGP になっていた。
 * その結果 LINE に貼っても **「なに食べよ ~食べたい料理が見つかる～」というアプリ紹介**が出て、
 * 受け取った側は «友達投票への招待» だと分からなかった。
 *
 * token ごとの動的 OGP（誰が・どの料理で、まで出す）は `/s/:token` の Cloud Run SSR が担当する。
 * こちらは **静的で良い**というオーナー判断のもと、「投票への招待」だと分かる文言までを持たせる。
 *
 * #2194 【設計】投票で決まるのは «料理» で、店はその料理から見る。「全員に合う店が決まる」とは書かない。
 *
 * ⚠️ `image` は敢えて持たない。ロケール既定の OG 画像を使い回す。
 * 投票専用の画像を足すなら `app-expo/public/og/` に 8 枚（1200x630）追加してからにすること。
 * ここだけ差し替えて画像が 404 になると、**OGP ごと表示されなくなる**（SNS は 1 枚でも欠けると
 * カード自体を出さないことがある）。
 */
export const VOTE_SEO_BY_PUBLIC_LOCALE: Record<PublicLocale, Pick<SeoData, "title" | "description">> = {
	"ja-JP": {
		title: "友達と投票して、今日食べる料理を決めよう",
		description:
			"候補の料理にタップで投票するだけ。みんなの票がそろったら、選ばれた料理が食べられる近くのお店を見られます。",
	},
	"en-US": {
		title: "Vote with friends and decide what to eat",
		description:
			"Just tap to vote on the dishes you like. When the votes are in, open the top dish to see nearby restaurants that serve it.",
	},
	"fr-FR": {
		title: "Votez entre amis pour choisir quoi manger",
		description:
			"Votez d’un simple geste pour les plats qui vous tentent. Une fois les votes réunis, ouvrez le plat gagnant pour voir les restaurants proches qui le servent.",
	},
	"zh-CN": {
		title: "和朋友一起投票，决定今天吃什么",
		description: "看着菜品照片点一下就能投票。大家投完之后，就能查看附近供应这道菜的餐厅。",
	},
	"ar-SA": {
		title: "صوّت مع أصدقائك لتحديد ما ستأكلونه",
		description:
			"صوّت بلمسة واحدة للأطباق التي تعجبك. وبعد اكتمال التصويت، افتح الطبق الفائز لترى المطاعم القريبة التي تقدّمه.",
	},
	"ko-KR": {
		title: "친구들과 투표해서 오늘 먹을 요리를 정해요",
		description: "마음에 드는 요리를 탭해서 투표하면 끝. 투표가 모이면 뽑힌 요리를 파는 가까운 식당을 볼 수 있습니다.",
	},
	"es-ES": {
		title: "Votad entre amigos y decidid qué comer",
		description:
			"Vota con un toque los platos que te apetecen. Cuando estén todos los votos, abre el plato ganador y verás los restaurantes cercanos que lo sirven.",
	},
	"hi-IN": {
		title: "दोस्तों के साथ वोट करके तय करें कि आज क्या खाना है",
		description:
			"जो डिश पसंद हो उस पर टैप करके वोट करें। सबके वोट आने के बाद, चुनी गई डिश परोसने वाले आस-पास के रेस्टोरेंट देखें।",
	},
};

/**
 * 友達投票の共有 URL か（ロケールの有無に依存しない）。
 *
 * 例: `/ja-JP/search/dish-category-group-votes/<token>/vote`
 */
const VOTE_PATH_PATTERN = /\/search\/dish-category-group-votes(\/|$)/;

/**
 * パスに応じた «静的な» SEO 既定値を返す。
 *
 * ## ⚠️ これはレンダー時に決まらなければ意味がない
 * `useSeo` は `useFocusEffect` の中で push するため、**expo export の prerender では一切走らない**。
 * つまり画面側で `useSeo` を書いても、SNS のクローラが読む初回 HTML には反映されない。
 * ここを `[locale]/_layout.tsx` の `seoDefaults`（レンダー時に評価される useMemo）から呼ぶことで、
 * prerender 済み HTML に載る。
 *
 * 実行時の上書き（`useSeo`）は従来どおりこの既定値の上に乗る。
 */
export function resolveStaticSeoForPath(locale: PublicLocale, pathname: string): SeoData {
	const base = DEFAULT_SEO_BY_PUBLIC_LOCALE[locale];
	if (!VOTE_PATH_PATTERN.test(pathname)) return base;

	const vote = VOTE_SEO_BY_PUBLIC_LOCALE[locale];
	return { ...base, title: vote.title, description: vote.description, imageAlt: vote.title };
}
