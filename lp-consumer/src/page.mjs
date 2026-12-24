/** 一般向けサイトの 1 ページ。本文は JavaScript 無しで読める */
const escape = (text) => text.replaceAll("&", "&amp;").replaceAll('"', "&quot;").replaceAll("<", "&lt;");

const image = ({ src, widths, sizes, width, height, alt, isFirst, className }) =>
	`<img${className ? ` class="${className}"` : ""} src="/img/${src}-${widths.at(-1)}.webp" srcset="${widths
		.map((size) => `/img/${src}-${size}.webp ${size}w`)
		.join(", ")}" sizes="${sizes}" width="${width}" height="${height}" alt="${escape(alt)}" ${
		isFirst ? 'fetchpriority="high"' : 'loading="lazy"'
	} decoding="async" />`;

const phone = (name, alt, isFirst) =>
	`<div class="phone">${image({ src: `screen-${name}`, widths: [390, 640], sizes: "(min-width: 1024px) 320px, 280px", width: 390, height: 780, alt, isFirst })}</div>`;

export function renderPage(config) {
	const { businessUrl, siteUrl } = config;
	const title = "なに食べよ | 料理の写真を1枚選ぶと、近くのお店が見つかるアプリ";
	const description =
		"食べたい料理の写真を1枚選ぶと、近くのお店が表示されます。だれと行くかに合わせて料理を提案し、友達との投票でも決められます。無料、日本国内のお店に対応。";
	const web = config.webApp("ja-JP");

	const get = (id) => `
		<div class="get" data-primary="${config.primaryCta}">
			<div class="stores">
				<a class="store" data-os="ios" href="${config.appStore}"><img src="/badge-app-store-ja.svg" width="131" height="48" alt="App Store からダウンロード" /></a>
				<a class="store" data-os="android" href="${config.googlePlay}"><img src="/badge-google-play-ja.webp" width="162" height="48" alt="Google Play で手に入れよう" /></a>
			</div>
			<a class="web" href="${web}">アプリを入れずにブラウザで探す</a>
			<div class="qr">
				<img src="/qr-store.svg" width="112" height="112" alt="" loading="lazy" />
				<p id="${id}">スマートフォンのカメラで読み取ると、ストアが開きます。</p>
			</div>
		</div>`;

	const step = (name, heading, body, alt) => `
				<li>
					${image({ src: `step-${name}`, widths: [390, 760], sizes: "(min-width: 768px) 350px, 100vw", width: 390, height: 340, alt })}
					<h3>${heading}</h3>
					<p>${body}</p>
				</li>`;

	const faq = [
		["無料で使えますか", "アプリもブラウザ版も、無料で使えます。"],
		[
			"会員登録は必要ですか",
			"料理とお店を探すだけなら、登録は必要ありません。食べたい料理の一覧を見返すときは、ログインが必要です。",
		],
		["どの地域のお店を探せますか", "日本国内のお店を探せます。海外のお店には対応していません。"],
		[
			"お店の情報が間違っていたら、どうすればよいですか",
			"お店のページにある「この情報が違う」から報告してください。内容を確認して修正します。",
		],
		...(businessUrl
			? [
					[
						"飲食店を経営しています。お店を載せられますか",
						`<a href="${businessUrl}">飲食店の方へ</a>のページから申し込んでください。`,
					],
				]
			: []),
	];

	return `<!doctype html>
<html lang="ja" prefix="og: https://ogp.me/ns#">
<head>
	<meta charset="utf-8" />
	<meta name="viewport" content="width=device-width, initial-scale=1, viewport-fit=cover" />
	<title>${title}</title>
	<meta name="description" content="${description}" />
	<meta name="theme-color" content="#ffffff" />
	${
		siteUrl
			? `<link rel="canonical" href="${siteUrl}/" />
	<meta property="og:url" content="${siteUrl}/" />`
			: `<meta name="robots" content="noindex" />`
	}
	<meta property="og:type" content="website" />
	<meta property="og:site_name" content="なに食べよ" />
	<meta property="og:title" content="${title}" />
	<meta property="og:description" content="${description}" />
	<meta property="og:locale" content="ja_JP" />
	<meta property="og:image" content="${config.appUrl}/og/ja-JP.jpg" />
	<meta name="twitter:card" content="summary_large_image" />
	<link rel="icon" href="/icon.webp" type="image/webp" />
	<link rel="stylesheet" href="/style.css" />
	<script src="/main.js" defer></script>
</head>
<body data-face="lp-b">
	<a class="skip" href="#main">本文へ移動する</a>
	<header class="wrap bar">
		<a class="logo" href="/"><img src="/icon.webp" width="32" height="32" alt="" />なに食べよ</a>
		<nav aria-label="ページ内の移動">
			<a href="#how">使い方</a>
			<a href="#faq">よくある質問</a>
			${businessUrl ? `<a href="${businessUrl}">飲食店の方へ</a>` : ""}
		</nav>
	</header>
	<main id="main">
		<section class="wrap hero">
			<div>
				<h1><span>比べる前に、</span><span>今日の店が決まる。</span></h1>
				<p class="lead">食べたい料理の写真を1枚選ぶと、近くのお店が出てきます。</p>
				${get("qr-top")}
				<p class="note">無料。日本国内のお店に対応しています。</p>
			</div>
			${phone("choose", "「あなたにおすすめの料理」の画面。鍋の写真のカードと「この料理にする！」のボタンが表示されている", true)}
		</section>

		<section id="how" class="alt">
			<div class="wrap">
				<h2>選ぶだけで、店まで。</h2>
				<ol class="steps">${step(
					"search",
					"場所と、だれと行くかを選ぶ",
					"現在地か駅の名前を入れ、朝食・ランチ・夜ごはん・夜食から時間帯を選びます。",
					"検索の画面。場所に「現在地」、時間帯に「夜ごはん」を選んでいる",
				)}${step(
					"choose",
					"食べたい料理を1枚選ぶ",
					"条件に合う料理の写真が並びます。左右に送って、食べたいものを選びます。",
					"料理のカード。「寒い夜に、ふたりで囲む鍋」という紹介文と「この料理にする！」のボタンがある",
				)}${step(
					"result",
					"お店を見て、地図で行く",
					"近くのお店が、料理の写真で並びます。気に入ったら、地図を開いて向かいます。",
					"近くのお店の画面。店名と料理の写真が表示されている",
				)}
				</ol>
			</div>
		</section>

		<section>
			<div class="wrap split">
				<div>
					<h2><span>「なんでもいい」と</span><span>言われた夜に。</span></h2>
					<p>だれと行くかを選ぶと、その場面に合う料理を提案します。ひとりで軽く済ませたい日も、家族で囲みたい日も、選ぶところから始められます。</p>
					<ul class="scenes">
						<li>おひとり様</li>
						<li>デート</li>
						<li>友達と</li>
						<li>家族と</li>
						<li>飲み会・宴会</li>
					</ul>
					<p>予算や、食べたい系統でも絞り込めます。</p>
				</div>
				${image({ src: "photo-choose", widths: [560, 1120], sizes: "(min-width: 1024px) 480px, 100vw", width: 560, height: 700, alt: "夕方の通りで、1人がスマートフォンを持ち、もう1人が画面の料理を指さしている", className: "photo" })}
			</div>
		</section>

		<section class="alt">
			<div class="wrap split">
				<div>
					<h2><span>決まらない時は、</span><span>みんなで決める。</span></h2>
					<p>料理の候補をリンクで送ると、友達が「好き」か「違う」を選びます。友達はアプリを入れていなくても、ブラウザで投票できます。</p>
					<p>結果は「好き」が多い順に並び、そのまま近くのお店を探せます。</p>
					${image({ src: "photo-table", widths: [768, 1536], sizes: "(min-width: 1024px) 480px, 100vw", width: 768, height: 512, alt: "木の卓に並んだ鉢と小皿へ、向かい合う2人の箸が伸びているところを真上から見た写真", className: "photo" })}
				</div>
				<div class="pair">
					${phone("vote", "投票の画面。鶏の水炊きの写真と、「違う」「好き」のボタンが表示されている")}
					${phone("vote-result", "投票の結果の画面。鶏の水炊きが1位、焼き鳥が2位に並んでいる")}
				</div>
			</div>
		</section>

		<section>
			<div class="wrap split">
				<div>
					<h2><span>食べたいを、</span><span>ためておく。</span></h2>
					<p>気になった料理を保存できます。SNSで見た動画のリンクからも、お店と料理を保存できます。</p>
					<p>たまった料理は、一覧・地図・カレンダーで見返せます。食べたら「食べた」に変えて、記録として残せます。</p>
				</div>
				${phone("saved", "保存した料理の一覧。「食べたい」と「食べた」の料理の写真が3列に並んでいる")}
			</div>
		</section>

		<section class="alt">
			<div class="wrap read">
				<h2>並び順は、お金で変わりません。</h2>
				<p>お店からお金を受け取って、検索結果の順番を上げることはしません。お店までの距離、営業しているかどうか、料理への評価と反応で並べます。</p>
			</div>
		</section>

		<section>
			<div class="wrap read">
				<h2>8つの言語で使えます。</h2>
				<p>海外から来た友達とも、それぞれの言語で同じ料理を選べます。探せるのは、日本国内のお店です。</p>
				<ul class="languages">
					${config.languages
						.map(
							([locale, name]) =>
								`<li><a href="${config.webApp(locale)}" lang="${locale}" hreflang="${locale}"${locale === "ar-SA" ? ' dir="rtl"' : ""}>${name}</a></li>`,
						)
						.join("\n\t\t\t\t\t")}
				</ul>
			</div>
		</section>

		<section id="faq" class="alt">
			<div class="wrap read">
				<h2>よくある質問</h2>
				${faq
					.map(
						([question, answer], index) => `<details${index === 0 ? " open" : ""}>
					<summary>${question}</summary>
					<p>${answer}</p>
				</details>`,
					)
					.join("\n\t\t\t\t")}
			</div>
		</section>
${
	businessUrl
		? `
		<section>
			<div class="wrap read">
				<h2>飲食店の方へ</h2>
				<p>メニューと写真を載せて、ネット予約を受け付けられます。</p>
				<p><a href="${businessUrl}">店舗向けの案内を見る</a></p>
			</div>
		</section>
`
		: ""
}
		<section class="last">
			${image({ src: "photo-street", widths: [800, 1600], sizes: "100vw", width: 1600, height: 900, alt: "雨上がりの夕暮れ、提灯と暖簾が灯る飲食店の細い通り" })}
			<div class="wrap">
				<h2>今日、なに食べよ。</h2>
				${get("qr-bottom")}
			</div>
		</section>
	</main>
	<footer>
		<div class="wrap">
			<nav aria-label="規約">
				<a href="${config.appUrl}/ja-JP/legal/terms">利用規約</a>
				<a href="${config.appUrl}/ja-JP/legal/privacy">プライバシーポリシー</a>
			</nav>
			<p>写真はイメージです。アプリの画面に表示している店名と料理は見本です。</p>
			<p>Apple、Apple のロゴは、米国および他の国々で登録された Apple Inc. の商標です。App Store は Apple Inc. のサービスマークです。Google Play および Google Play ロゴは、Google LLC の商標です。</p>
		</div>
	</footer>
</body>
</html>
`;
}
