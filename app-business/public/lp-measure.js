/**
 * #2194 紹介サイトの計測。一般向け（lp-consumer）と店舗向けの両方が、このファイルを読み込む。
 *
 *   <script type="module" src="/lp-measure.js" data-site="business" data-endpoint="/v1/lp/events">
 *   <a data-lp="cta_click" data-lp-id="apply">        選択されたときに記録する
 *   document.dispatchEvent(new CustomEvent("lp", { detail: { name, id } }))   ほかの処理からの記録
 *
 * 【設計】Cookie と端末の保存領域を使わない。同じ人の 2 回目の閲覧は区別できないが、同意の表示が要らず、
 * 閲覧者を特定しうる値を持たずに済む。送信は、ページを離れるときの 1 回にまとめる。
 */
const setting = document.querySelector("script[data-site]").dataset;
const query = new URLSearchParams(location.search);
const utm = {};
for (const key of ["source", "medium", "campaign"]) {
	const value = query.get(`utm_${key}`);
	if (value) utm[key] = value.slice(0, 60);
}
keepUtm();

// 自動操作のブラウザー（検査・検索エンジン）は、閲覧者として数えない
if (setting.endpoint && !navigator.webdriver && navigator.sendBeacon) measure();

function measure() {
	const visitId = newId();
	const queue = [];
	const once = new Set();
	const vitals = { lcpMs: 0, inpMs: 0, clsMilli: 0 };

	const add = (name, detail = {}) => {
		queue.push({ name, atMs: Math.round(performance.now()), ...detail });
		if (queue.length >= 20) flush();
	};
	const addOnce = (name, id) => {
		if (once.has(`${name} ${id}`)) return;
		once.add(`${name} ${id}`);
		add(name, { id });
	};
	function flush() {
		if (queue.length === 0) return;
		const body = {
			site: setting.site,
			visitId,
			path: location.pathname,
			language: document.documentElement.lang,
			viewport: innerWidth < 768 ? "phone" : innerWidth < 1200 ? "tablet" : "pc",
			referrerHost: referrerHost(),
			utm,
			events: queue.splice(0),
		};
		navigator.sendBeacon(setting.endpoint, new Blob([JSON.stringify(body)], { type: "application/json" }));
	}

	add("view");
	watchSections(addOnce);
	document.addEventListener("click", ({ target }) => {
		const element = target.closest?.("[data-lp]");
		if (!element) return;
		add(element.dataset.lp, { id: element.dataset.lpId, section: element.closest("section[id]")?.id });
	});
	const openAtFirst = new Set(document.querySelectorAll("details[open]"));
	document.addEventListener(
		"toggle",
		({ target }) => {
			// 最初から開いている質問も、表示した時点で toggle が発生する
			const id = target.id || target.dataset.lpId;
			if (target.open && target.closest("section[id]") && id && !openAtFirst.delete(target)) addOnce("faq_open", id);
		},
		true,
	);
	document.addEventListener("lp", ({ detail }) => {
		if (detail.name.endsWith("_start")) addOnce(detail.name, detail.id);
		else add(detail.name, { id: detail.id });
	});
	watchVitals(vitals);
	addEventListener("visibilitychange", () => {
		if (document.visibilityState !== "hidden") return;
		if (vitals.lcpMs > 0 && !once.has("web_vitals")) {
			once.add("web_vitals");
			add("web_vitals", vitals);
		}
		flush();
	});
}

/** 画面の中央に来た節を 1 回だけ記録する */
function watchSections(addOnce) {
	const observer = new IntersectionObserver(
		(entries) => {
			for (const { isIntersecting, target } of entries) {
				if (!isIntersecting) continue;
				observer.unobserve(target);
				addOnce("section_view", target.id);
			}
		},
		{ rootMargin: "-50% 0px -50% 0px" },
	);
	for (const section of document.querySelectorAll("main section[id]")) observer.observe(section);
}

/** LCP・CLS・INP。数え方は web.dev の定義（CLS は 1 秒以内に続くずれの合計の最大） */
function watchVitals(vitals) {
	const watch = (type, handle, options) => {
		try {
			new PerformanceObserver((list) => list.getEntries().forEach(handle)).observe({
				type,
				buffered: true,
				...options,
			});
		} catch {
			// 対応していないブラウザーでは 0 のまま送る
		}
	};
	watch("largest-contentful-paint", (entry) => {
		vitals.lcpMs = Math.round(entry.startTime);
	});
	let [total, first, last] = [0, 0, 0];
	watch("layout-shift", (entry) => {
		if (entry.hadRecentInput) return;
		if (entry.startTime - last > 1000 || entry.startTime - first > 5000) [total, first] = [0, entry.startTime];
		last = entry.startTime;
		total += entry.value;
		vitals.clsMilli = Math.max(vitals.clsMilli, Math.round(total * 1000));
	});
	watch(
		"event",
		(entry) => {
			if (entry.interactionId) vitals.inpMs = Math.max(vitals.inpMs, Math.round(entry.duration));
		},
		{ durationThreshold: 40 },
	);
}

/** 広告から来たことを、サイトの中を移動しても残す。端末に保存しないので、リンクに付けて渡す */
function keepUtm() {
	const kept = [...query].filter(([key]) => key.startsWith("utm_"));
	if (kept.length === 0) return;
	for (const link of document.querySelectorAll('a[href^="/"]')) {
		const url = new URL(link.href);
		for (const [key, value] of kept) url.searchParams.set(key, value);
		link.href = `${url.pathname}${url.search}${url.hash}`;
	}
}
export function referrerHost() {
	try {
		const { host } = new URL(document.referrer);
		return host === location.host ? null : host;
	} catch {
		return null;
	}
}
/** randomUUID は https でだけ使える */
export function newId() {
	return (
		crypto.randomUUID?.() ??
		"10000000-1000-4000-8000-100000000000".replace(/[018]/g, (digit) =>
			(digit ^ (crypto.getRandomValues(new Uint8Array(1))[0] & (15 >> (digit / 4)))).toString(16),
		)
	);
}
