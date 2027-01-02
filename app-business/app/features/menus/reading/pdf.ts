/**
 * #2246 PDF のメニュー表を、ページごとの画像にする。読み取りは写真と同じ経路で行う。
 *
 * 【設計】
 * - PDF の文字は、メニュー表の装飾のために順序や対応が崩れていることが多い。画像にして写真と同じ読み取りを行い、
 *   確認の表でも元のページと照合できるようにする。
 * - この部品は大きいため、PDF が選択された時だけ読み込む（事前の取得からも除く。scripts/build-sw.mjs）。
 */
import { getDocument, GlobalWorkerOptions, type PDFDocumentProxy } from "pdfjs-dist/legacy/build/pdf.mjs";
import workerUrl from "pdfjs-dist/legacy/build/pdf.worker.min.mjs?url";

/** 日本語の文字の対応表。古い書き出しの PDF だけが使うため、必要なファイルだけを取得する */
const CMAPS = import.meta.glob<string>(
	[
		"/node_modules/pdfjs-dist/cmaps/{H,V}.bcmap",
		"/node_modules/pdfjs-dist/cmaps/{78,83,90,Add,EUC,Ext,RKSJ,UniJIS,Adobe-Japan1}*.bcmap",
	],
	{ query: "?url&no-inline", import: "default", eager: true, exhaustive: true },
);
class AssetFactory {
	async fetch({ kind, filename }: { kind: string; filename: string }): Promise<Uint8Array> {
		const url = kind === "cMapUrl" ? CMAPS[`/node_modules/pdfjs-dist/cmaps/${filename}`] : undefined;
		if (!url) throw new Error(`PDF_ASSET_MISSING:${filename}`);
		const response = await fetch(url);
		if (!response.ok) throw new Error(`PDF_ASSET_FAILED:${response.status}`);
		return new Uint8Array(await response.arrayBuffer());
	}
}

/** locked: パスワード付き / broken: 開けない */
export class PdfError extends Error {
	constructor(readonly reason: "locked" | "broken") {
		super(reason);
	}
}
/** 送信前の縮小（features/photos/upload.ts）と同じ大きさ。小さい文字の価格も読める */
const MAX_EDGE = 2560;

async function open(data: Uint8Array): Promise<PDFDocumentProxy> {
	GlobalWorkerOptions.workerSrc = workerUrl;
	try {
		return await getDocument({
			data,
			BinaryDataFactory: AssetFactory,
			cMapUrl: "cmaps/",
			cMapPacked: true,
			useWorkerFetch: false,
			// 配信の決まり（CSP）は WebAssembly を許可していない
			useWasm: false,
			enableXfa: false,
		}).promise;
	} catch (error) {
		throw new PdfError((error as Error | null)?.name === "PasswordException" ? "locked" : "broken");
	}
}

/** 先頭から maxPages ページまでを画像にする */
export async function pdfToImages(
	data: Uint8Array,
	maxPages: number,
	onPage: (done: number, total: number) => void,
): Promise<{ images: Blob[]; pages: number }> {
	const document_ = await open(data);
	try {
		const total = Math.min(document_.numPages, maxPages);
		const images: Blob[] = [];
		for (let n = 1; n <= total; n += 1) {
			onPage(n - 1, total);
			const page = await document_.getPage(n);
			const size = page.getViewport({ scale: 1 });
			const viewport = page.getViewport({ scale: MAX_EDGE / Math.max(size.width, size.height) });
			const canvas = document.createElement("canvas");
			canvas.width = Math.round(viewport.width);
			canvas.height = Math.round(viewport.height);
			await page.render({ canvas, viewport, background: "#fff" }).promise; // design-ok: PDF の用紙の白。画面の色ではない
			page.cleanup();
			const blob = await new Promise<Blob | null>((resolve) => canvas.toBlob(resolve, "image/jpeg", 0.88));
			// 端末の描画の領域を早く返す。残すと、ページ数の多い PDF で画面が停止する
			canvas.width = 0;
			canvas.height = 0;
			if (!blob) throw new PdfError("broken");
			images.push(blob);
		}
		return { images, pages: document_.numPages };
	} catch (error) {
		throw error instanceof PdfError ? error : new PdfError("broken");
	} finally {
		void document_.loadingTask.destroy();
	}
}
