import { LEGAL } from "./config";

/** 事業者が記入・決定する所（【記入: …】）を強調する */
function LegalText({ children }: { children: string }) {
	return children.split(/(【[^】]+】)/).map((part, index) =>
		part.startsWith("【") ? (
			<mark key={index} className="rounded-s bg-warn-tint px-1 font-bold text-warn">
				{part.slice(1, -1)}
			</mark>
		) : (
			part
		),
	);
}

/** 下書きを表示しているページの先頭に置く */
export function DraftNotice() {
	if (LEGAL.isPublished) return null;
	return (
		<div role="note" className="mt-6 max-w-read rounded-l border border-warn-line bg-warn-tint p-4 text-warn">
			<p className="font-bold">下書きです。弁護士の確認は完了していません。</p>
			<p className="mt-1">
				動作確認環境でだけ表示しています。背景に色が付いた項目は、公開までに事業者が記入または決定します。
			</p>
		</div>
	);
}

export function LegalRows({ rows }: { rows: readonly (readonly [string, string])[] }) {
	return (
		<dl className="border-t border-line-strong">
			{rows.map(([name, body]) => (
				<div key={name} className="grid gap-1 border-b border-line-strong py-4 md:grid-cols-[200px_1fr] md:gap-8">
					<dt className="font-bold">{name}</dt>
					<dd className="max-w-read text-ink-2">
						<LegalText>{body}</LegalText>
					</dd>
				</div>
			))}
		</dl>
	);
}

/** 条と項。目次は、条の数が多い規約で必要な条を探すため */
export function LegalArticles({ articles }: { articles: readonly { title: string; items: readonly string[] }[] }) {
	const contents = (
		<ol className="mt-2 text-note">
			{articles.map(({ title }, index) => (
				<li key={title}>
					<a
						href={`#article-${index + 1}`}
						className="flex min-h-tap items-center underline-offset-4 hover-fine:underline">
						第{index + 1}条 {title}
					</a>
				</li>
			))}
		</ol>
	);
	return (
		<div className="grid items-start gap-8 lg:grid-cols-[minmax(0,1fr)_260px] lg:gap-16">
			<nav aria-label="目次" className="rounded-l bg-canvas-alt px-5 py-2 lg:order-last lg:py-5">
				<details className="lg:hidden">
					<summary className="flex min-h-tap items-center font-bold">目次を表示する</summary>
					{contents}
				</details>
				<h2 className="font-bold max-lg:hidden">目次</h2>
				<div className="max-lg:hidden">{contents}</div>
			</nav>
			<div className="grid gap-10">
				{articles.map(({ title, items }, index) => (
					<section key={title} id={`article-${index + 1}`} className="scroll-mt-20">
						<h2 className="text-h3 font-bold">
							第{index + 1}条（{title}）
						</h2>
						<ol className="mt-3 grid list-decimal gap-2 pl-6 text-ink-2">
							{items.map((item) => (
								<li key={item} className="max-w-read pl-1">
									<LegalText>{item}</LegalText>
								</li>
							))}
						</ol>
					</section>
				))}
			</div>
		</div>
	);
}
