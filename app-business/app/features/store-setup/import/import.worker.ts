import type { SheetAnswer, SheetRequest } from "./reader";
import { ImportSheet } from "./tasks";

const sheet = new ImportSheet();

addEventListener("message", ({ data: { id, ...request } }: MessageEvent<SheetRequest>) => {
	let answer: SheetAnswer;
	try {
		const result = request.name === "open" ? sheet.open(...request.args) : sheet.check(...request.args);
		answer = { id, ok: true, result };
	} catch (error) {
		// 例外の文には顧客の情報が入ることがあるため、名前だけを返す
		answer = { id, ok: false, error: error instanceof Error ? error.name : "Error" };
	}
	postMessage(answer);
});
