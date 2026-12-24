import { text } from "node:stream/consumers";
import { PassThrough } from "node:stream";
import { renderToPipeableStream } from "react-dom/server";
import { ServerRouter, type EntryContext } from "react-router";
import { SpaShellContext } from "./spaShell";

/**
 * #2197 【設計】サーバーは立てないので、ここが動くのはビルドのときだけ（紹介のページと、殻だけの HTML を作る）。
 * 殻は «/» として描かれるため、JS を載せない紹介のページと見分けが付かない。どちらを描いているかを root へ渡す。
 */
export default async function handleRequest(request: Request, status: number, headers: Headers, context: EntryContext) {
	const html = await new Promise<string>((resolve, reject) => {
		const { pipe } = renderToPipeableStream(
			<SpaShellContext value={context.isSpaMode}>
				<ServerRouter context={context} url={request.url} />
			</SpaShellContext>,
			{
				// 全部を描き終えてから 1 枚の HTML にする（途中を配ると、画面を起こすデータが欠ける）
				onAllReady() {
					text(pipe(new PassThrough())).then(resolve, reject);
				},
				onError: reject,
			},
		);
	});
	headers.set("Content-Type", "text/html; charset=utf-8");
	return new Response(html, { status, headers });
}
