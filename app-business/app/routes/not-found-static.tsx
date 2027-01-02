import type { RouteHandle } from "../root";

export const handle: RouteHandle = { face: "lp-b", isStatic: true };
export const meta = () => [{ title: "ページが見つかりません" }, { name: "robots", content: "noindex" }];

/** Hosting が «無い URL» に返す 404.html のもと（JS 無し） */
export default function NotFoundStatic() {
	return (
		<main className="mx-auto flex min-h-dvh max-w-read flex-col justify-center gap-4 px-gutter">
			<h1 className="text-h2 font-bold">ページが見つかりません</h1>
			<p>URL が変更されたか、入力に誤りがある可能性があります。</p>
			<ul className="flex flex-col gap-1">
				<li>
					<a
						href="/"
						className="inline-flex min-h-tap items-center font-medium text-link hover-fine:underline hover-fine:underline-offset-4">
						店舗向けサービスのご案内
					</a>
				</li>
				<li>
					<a
						href="/login"
						className="inline-flex min-h-tap items-center font-medium text-link hover-fine:underline hover-fine:underline-offset-4">
						ログイン
					</a>
				</li>
			</ul>
		</main>
	);
}
