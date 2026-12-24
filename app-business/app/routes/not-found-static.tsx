import type { RouteHandle } from "../root";

export const handle: RouteHandle = { face: "lp-b", isStatic: true };
export const meta = () => [{ title: "ページがありません" }, { name: "robots", content: "noindex" }];

/** Hosting が «無い URL» に返す 404.html のもと（JS 無し） */
export default function NotFoundStatic() {
	return (
		<main className="mx-auto flex min-h-dvh max-w-read flex-col justify-center gap-4 px-gutter">
			<h1 className="text-h2 font-bold">このページはありません</h1>
			<p>住所が変わったか、打ち間違いかもしれません。</p>
			<ul className="flex flex-col gap-1">
				<li>
					<a href="/" className="inline-flex min-h-tap items-center font-bold underline underline-offset-4">
						お店のかたへ（紹介のページ）
					</a>
				</li>
				<li>
					<a href="/login" className="inline-flex min-h-tap items-center font-bold underline underline-offset-4">
						ログイン
					</a>
				</li>
			</ul>
		</main>
	);
}
