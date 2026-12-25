import type { ReadError } from "@shared/domain/import";

/** 選択できるファイル。端末によっては種類（type）が空になるため、拡張子でも判定する */
export const ACCEPT =
	"image/*,.heic,.heif,.pdf,.xlsx,.xlsm,.xls,.csv,.tsv,.txt,application/pdf,text/csv,text/plain,text/tab-separated-values";
export const MAX_FILE_MB = 20;

export type FileKind = "photo" | "pdf" | "workbook" | "table" | "text";
/** メッセージのキー（file_…）と一致する */
export type FileProblem = "unsupported" | "too_large" | "old" | "broken" | "locked" | "empty" | "not_table" | "offline";

export function kindOf({ name, type }: Pick<File, "name" | "type">): FileKind | null {
	const extension = /\.([a-z0-9]+)$/i.exec(name)?.[1].toLowerCase() ?? "";
	if (type === "application/pdf" || extension === "pdf") return "pdf";
	if (["xlsx", "xlsm", "xls"].includes(extension)) return "workbook";
	if (["csv", "tsv"].includes(extension) || type === "text/csv") return "table";
	if (extension === "txt" || type === "text/plain") return "text";
	if (type.startsWith("image/") || ["heic", "heif", "jpg", "jpeg", "png", "webp"].includes(extension)) return "photo";
	return null;
}
/** File の name・type は自身のプロパティではないため、`{ size, ...file }` のように展開すると失われる */
export function problemOf(file: Pick<File, "name" | "type" | "size">): FileProblem | null {
	const kind = kindOf(file);
	if (kind === null) return "unsupported";
	if (file.size === 0) return "empty";
	// 写真は送信する前に端末で縮小するため、ここでは大きさを制限しない
	return kind !== "photo" && file.size > MAX_FILE_MB * 1024 * 1024 ? "too_large" : null;
}
const TABLE_PROBLEMS: Partial<Record<ReadError, FileProblem>> = {
	empty: "empty",
	no_data: "empty",
	too_large: "too_large",
	spreadsheet_file: "old",
};
export const tableProblem = (reason: ReadError): FileProblem => TABLE_PROBLEMS[reason] ?? "not_table";
