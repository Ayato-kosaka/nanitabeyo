// 画面の計測。原則のうち、数値で判定できる項目だけを検査する。
// Playwright の試験からも使用できる: checkMetrics(await page.evaluate(measure, BRAND), RULES.consumer)

export const BRAND = [240, 85, 55]; // #F05537（P9）
/** 紹介サイトは、同じ種類の操作の反復を認めるため、異なる名称の数で数える */
export const RULES = {
	consumer: { dishInFirstView: true },
	business: { dishInFirstView: false },
	analytics: { dishInFirstView: false },
	site: { dishInFirstView: false, distinct: true },
};

/** ページの中で実行する。料理の画像は data-media="dish"（React Native では dataSet={{ media: "dish" }}）または testID dish-media-visual で識別する */
export function measure(brand) {
	const box = (e) => e.getBoundingClientRect();
	const inView = (r) =>
		r.width > 0 && r.height > 0 && r.bottom > 0 && r.top < innerHeight && r.right > 0 && r.left < innerWidth;
	const shown = (e) => {
		const s = getComputedStyle(e);
		return s.visibility !== "hidden" && s.display !== "none" && Number(s.opacity) > 0.1;
	};
	const branded = (e) => {
		const m =
			getComputedStyle(e)
				.backgroundColor.match(/[\d.]+/g)
				?.map(Number) ?? [];
		return (m[3] ?? 1) > 0.5 && brand.every((v, i) => Math.abs(v - m[i]) <= 12);
	};
	const area = (e) => box(e).width * box(e).height;
	const filled = (e) => branded(e) || [...e.children].some((c) => branded(c) && area(c) > area(e) * 0.7);
	const label = (e) =>
		(e.getAttribute("aria-label") || e.innerText || e.id || e.tagName).trim().replace(/\s+/g, " ").slice(0, 24);
	const clickable = [
		...document.querySelectorAll('button,a[href],[role="button"],[role="link"],[tabindex="0"]'),
	].filter((e) => shown(e) && inView(box(e)));
	const visibleArea = (e) => {
		const r = box(e);
		return shown(e) && inView(r)
			? (Math.min(r.right, innerWidth) - Math.max(r.left, 0)) * (Math.min(r.bottom, innerHeight) - Math.max(r.top, 0))
			: 0;
	};
	// 入れ子になった要素を二重に数えない
	const dishes = [...document.querySelectorAll('[data-media="dish"],[data-testid="dish-media-visual"]')].filter(
		(e, _, all) => !all.some((o) => o !== e && o.contains(e)),
	);
	return {
		primary: clickable
			.filter((e) => filled(e) && !clickable.some((p) => p !== e && p.contains(e) && filled(p)))
			.map(label),
		// 文章の中のリンクは、行の高さに従うため対象としない
		small: clickable
			.filter((e) => getComputedStyle(e).display !== "inline" && Math.min(box(e).width, box(e).height) < 32)
			.map((e) => `${label(e)}（${Math.round(Math.min(box(e).width, box(e).height))}px）`),
		dishShare: Number((dishes.reduce((n, e) => n + visibleArea(e), 0) / (innerWidth * innerHeight)).toFixed(3)),
		overflow: document.documentElement.scrollWidth - innerWidth,
		broken: [...document.images]
			.filter((i) => shown(i) && i.complete && i.naturalWidth === 0)
			.map((i) => i.alt || i.src.slice(-40)),
	};
}

/** minDishShare: 本番の同じ画面の値。指定した場合は、下回ると不合格とする */
export function checkMetrics(m, rule, { minDishShare = 0 } = {}) {
	const out = [];
	const primary = rule.distinct ? [...new Set(m.primary)] : m.primary;
	if (primary.length > 1)
		out.push(`ブランド色の主要な操作が ${primary.length} 件ある（上限 1 件）: ${primary.join("、")}`);
	if (rule.dishInFirstView && m.dishShare === 0)
		out.push('最初の画面に、料理の写真・動画が無い（または、識別子 data-media="dish" が付いていない）');
	if (m.dishShare < minDishShare)
		out.push(`最初の画面の料理の面積（${m.dishShare}）が、本番（${minDishShare}）を下回る`);
	if (m.overflow > 1) out.push(`横方向に ${m.overflow}px はみ出している`);
	if (m.broken.length) out.push(`読み込めない画像がある: ${m.broken.join("、")}`);
	if (m.small.length) out.push(`押す範囲が 32px 未満の操作がある: ${m.small.slice(0, 5).join("、")}`);
	return out;
}
