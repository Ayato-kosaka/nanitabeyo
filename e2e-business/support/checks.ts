import AxeBuilder from "@axe-core/playwright";
import { expect, type Page } from "@playwright/test";

/**
 * 店舗向けサイトの、合格した見た目（#2238）で、色の対比の基準を下回る組み合わせ（文字の色 地の色）。
 * .lp の中の、この組み合わせだけを除く。サイトのほかの色と、申込みフォームは、今までどおり見る。
 */
const APPROVED_ON_SITE = [
	// ブランド色と白のボタン・印・表の見出し
	"#f05537 #ffffff",
	"#ffffff #f05537",
	// 金額（料金表とシミュレーション）
	"#f05537 #fff6f3",
	"#f05537 #ffede7",
	"#f05537 #ffdfc0",
	// 大きい見出しと番号
	"#ffffff #f99d86",
	"#fa6b45 #ffffff",
	"#fa6b45 #f0efed",
	"#fa6b45 #fff1a3",
	"#fa6b45 #fff6cf",
	"#fa6b45 #fff1ec",
];

/** WCAG 2.2 の AA まで。色の組み合わせは、明暗のどちらでも見る */
export async function expectAccessible(page: Page): Promise<void> {
	// 窓が開く途中（不透明度が変化している間）は、背後の文字の色を正しく計算できない。読み込み中の点滅は終わらないため待たない
	await page.evaluate(() =>
		Promise.all(
			document
				.getAnimations()
				.filter((animation) => animation.effect?.getComputedTiming().endTime !== Infinity)
				.map((animation) => animation.finished.catch(() => undefined)),
		),
	);
	const axe = new AxeBuilder({ page }).withTags(["wcag2a", "wcag2aa", "wcag21a", "wcag21aa", "wcag22aa"]);
	// メニューが開いている間は、後ろへ移れないようにして隠している。axe は窓（dialog）しか見分けない
	if (await page.getByRole("menu").isVisible()) axe.disableRules("aria-hidden-focus");
	const { violations: all } = await axe.analyze();
	// 主ボタンの色（白文字で 3.5:1）は 2026-12-24 のオーナー決定。この組み合わせだけを除き、ほかの色は今までどおり見る。
	// 一般向けサイト（lp-consumer）では、同じ色の部品のクラス名が .cta である
	const isInside = (selectors: string[], area: string) =>
		page.evaluate(([list, area]) => list.map((selector) => !!document.querySelector(selector)?.closest(area)), [
			selectors,
			area,
		] as const);
	const contrast = all.find((rule) => rule.id === "color-contrast");
	const targets = contrast?.nodes.map((node) => String(node.target.at(-1))) ?? [];
	const onCta = await isInside(targets, ".bg-cta, .cta");
	const onSite = await isInside(targets, ".lp");
	const exempt = (contrast?.nodes ?? []).map((node, index) => {
		const { fgColor, bgColor } = (node.any[0]?.data ?? {}) as { fgColor?: string; bgColor?: string };
		return onCta[index] || (onSite[index] && APPROVED_ON_SITE.includes(`${fgColor} ${bgColor}`));
	});
	const violations = all
		.map((rule) => (rule === contrast ? { ...rule, nodes: rule.nodes.filter((_, index) => !exempt[index]) } : rule))
		.filter((rule) => rule.nodes.length > 0);
	const found = violations.map(
		(rule) =>
			`${rule.id}: ${rule.help}\n    ${rule.nodes
				.map((node) => node.target.join(" "))
				.slice(0, 5)
				.join("\n    ")}`,
	);
	expect.soft(found, `読み上げ・色・名前 ${page.url()}`).toEqual([]);
}

/** 横にはみ出さない・押す所が 44px 以上（1280px 以上でマウスを使う端末は 30px 以上）・1 文字だけの行が無い */
export async function expectTidy(page: Page): Promise<void> {
	const problems = await page.evaluate(() => {
		const found: string[] = [];
		const { scrollWidth, clientWidth, scrollHeight, clientHeight } = document.documentElement;
		if (scrollWidth > clientWidth) found.push(`横にはみ出している: ${scrollWidth} > ${clientWidth}`);
		// 1 画面に収める画面では、中の領域だけがスクロールする。画面全体が動くと、下に空白が表示される
		if (document.querySelector(".app-viewport") && scrollHeight > clientHeight) {
			found.push(`画面全体が縦にスクロールする: ${scrollHeight} > ${clientHeight}`);
		}
		const describe = (element: Element) =>
			`<${element.tagName.toLowerCase()}> ${(element.getAttribute("aria-label") ?? element.textContent ?? "").trim().slice(0, 30)}`;
		const least = matchMedia("(min-width: 1280px) and (pointer: fine)").matches ? 30 : 44;
		const isShown = (element: Element) => {
			const box = element.getBoundingClientRect();
			// 閉じた <details> の中は、表示しなくても大きさを持つ
			return box.width > 1 && box.height > 1 && element.checkVisibility({ visibilityProperty: true });
		};
		for (const element of document.querySelectorAll(
			"button, a[href], select, input, textarea, [role=button], [role=tab]",
		)) {
			// 文の途中のリンクは、行の高さのままでよい
			if (!isShown(element) || element.closest("p, .sr-only, [aria-hidden=true]")) continue;
			// 印だけの部品（チェック・切り替え）は、ラベルごと押せる大きさで見る
			const box = (element.closest("label") ?? element).getBoundingClientRect();
			// 見た目を小さくして、押せる範囲だけ ::after で広げている部品がある（表の行は、行全体に広げている）
			const after = getComputedStyle(element, "::after");
			const isSpread = after.position === "absolute";
			const spread = isSpread ? Math.max(0, -Number.parseFloat(after.top)) * 2 : 0;
			const row = isSpread ? [Number.parseFloat(after.width) || 0, Number.parseFloat(after.height) || 0] : [0, 0];
			const width = Math.round(Math.max(box.width + spread, row[0]!));
			const height = Math.round(Math.max(box.height + spread, row[1]!));
			if (height < least || width < least) found.push(`押す所が小さい: ${width}x${height} ${describe(element)}`);
		}
		for (const element of document.querySelectorAll("p, h1, h2, h3, button, a, dt, dd, li, label")) {
			const text = [...element.childNodes].find(
				(node) => node.nodeType === 3 && (node.textContent ?? "").trim().length > 2,
			);
			if (!text || !isShown(element)) continue;
			const lines = new Map<number, number>();
			for (let index = 0; index < text.textContent!.length; index++) {
				const range = document.createRange();
				range.setStart(text, index);
				range.setEnd(text, index + 1);
				const box = range.getBoundingClientRect();
				if (box.width > 0) lines.set(Math.round(box.top), (lines.get(Math.round(box.top)) ?? 0) + 1);
			}
			const last = [...lines].sort((a, b) => a[0] - b[0]).at(-1);
			if (lines.size > 1 && last?.[1] === 1) found.push(`1 文字だけの行がある: ${describe(element)}`);
		}
		return found;
	});
	expect.soft(problems, "見た目の決まり").toEqual([]);
}
