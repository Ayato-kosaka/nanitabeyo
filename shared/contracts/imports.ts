/**
 * #2194 ほかの予約台帳・表計算からの取り込み（`data:import`）。b11 §7-3。
 *
 * 【設計】
 * - 受け付けるのは、店舗が自分の権限で書き出したファイルだけ。ほかのサービスの ID・パスワードは受け取らない。
 * - 列の割り当てと内容の修正は画面（Web Worker）で行い、サーバーへ送るのは «ファイル・列の割り当て・修正した値» だけ。
 *   登録する内容は、サーバーが同じ部品（shared/domain/import）で計算し直す。画面が計算した結果は受け取らない。
 * - 流れ: ファイルの送信（draft）→ 確認（previewed）→ 実行（running → done）→ 取り消し（reverted。14 日以内）。
 * - 「確認」で見せた件数と、実行の直前に計算した件数が違えば 409 `EDITED_BY_OTHERS`。もう一度確認してもらう。
 */
import { z } from "zod";
import type { ColumnMap, KeptField, MenuCheck, PlanSummary, ReadError, SkipReason } from "../domain/import";
import { IMPORT_KINDS } from "../domain/import/fields";
import { MENU_CHOICES } from "../domain/import/planMenus";
import { IMPORT_LIMITS, TABLE_DELIMITERS, TABLE_ENCODINGS } from "../domain/import/read";
import { idSchema } from "./common";

/** 画面から取り込めるもの。営業時間は「営業時間」の画面で登録する */
export const IMPORT_TARGETS = ["guests", "future_reservations", "past_reservations", "menus"] as const;
export type ImportTarget = (typeof IMPORT_TARGETS)[number];

export const IMPORT_FILE_TYPE = "application/octet-stream";
/** `POST /imports?kind=&fileName=`。本文はファイルのバイト列（貼り付けは UTF-8 の文字） */
export const uploadImportInput = z.object({
	kind: z.enum(IMPORT_TARGETS),
	fileName: z.string().trim().min(1).max(200).optional(),
});

const cell = z.string().max(5_000);
const rowNo = z.coerce.number().int().min(1).max(1_000_000);
const columnMapSchema = z.object({
	version: z.literal(1),
	kind: z.enum(IMPORT_KINDS),
	signature: z.string().max(200),
	columns: z
		.array(
			z.object({ index: z.number().int().min(0), header: z.string().max(500), field: z.string().max(50).nullable() }),
		)
		.max(IMPORT_LIMITS.maxColumns),
});
const guestChoiceSchema = z.union([
	z.enum(["separate", "skip"]),
	z.object({ guestId: idSchema }).strict(),
	z.object({ rowNo: z.number().int().min(1) }).strict(),
]);

/** 列の割り当てと、店舗が決めたこと。取り込みの内容は、すべてこれとファイルから決まる */
export const previewImportInput = z.object({
	read: z
		.object({
			encoding: z.enum(TABLE_ENCODINGS).optional(),
			delimiter: z.enum(TABLE_DELIMITERS).optional(),
			headerRowNo: z.number().int().min(1).nullable().optional(),
		})
		.default({}),
	columnMap: columnMapSchema,
	/** 行番号 → 取り込まない、または項目ごとに修正した値 */
	edits: z
		.record(
			rowNo,
			z.object({ isSkipped: z.boolean().optional(), values: z.record(z.string().max(50), cell).optional() }),
		)
		.refine((edits) => Object.keys(edits).length <= 5_000, "too_many_edits")
		.default({}),
	/** 電話番号が同じで名前が違う行の、店舗の答え */
	choices: z.record(rowNo, guestChoiceSchema).default({}),
	answerForRest: z.enum(["separate", "skip"]).nullable().default(null),
	/** 料理の行についての、店舗の選択（`ImportPreview.menuChecks`）。選ぶまで登録しない行があっても、ほかの行は登録できる */
	menuChoices: z.record(rowNo, z.enum(MENU_CHOICES)).default({}),
	/** 過去の予約に時刻が無いときに登録する時刻（0 時からの分） */
	defaultStartMinute: z.number().int().min(0).max(2_159).nullable().default(null),
	/** メニューの価格が税込か、ファイルに書かれていないときの答え */
	priceIncludesTax: z.boolean().nullable().default(null),
});
export type PreviewImportInput = z.input<typeof previewImportInput>;
export type ImportDecisions = z.output<typeof previewImportInput>;

export const runImportInput = z.object({
	/** 確認の画面で見た内容の番号（`ImportPreview.planKey`） */
	planKey: z.string().min(1).max(100),
	/** 「この情報を、店舗が利用してよいことを確認しました」。だれがいつ確認したかを監査に残す */
	hasConfirmedRights: z.literal(true),
});
export type RunImportInput = z.input<typeof runImportInput>;

/** 列の割り当てと修正を画面で行うために要る、店舗の情報 */
export type ImportContext = {
	today: string;
	timeZone: string;
	dayEndHour: number;
	/** 市外局番の無い電話番号に付ける、店舗の市外局番 */
	areaCode: string | null;
	courses: readonly { id: string; name: string }[];
	tables: readonly { id: string; name: string }[];
	/** 過去の予約に時刻が無いときの初期値 */
	defaultStartMinute: number;
	/** 前回の列の割り当て。同じ見出しのファイルなら、そのまま使う */
	lastColumnMaps: Partial<Record<ImportTarget, ColumnMap>>;
	/** メニューは、店舗のページと結び付いた店舗だけ */
	canImportMenus: boolean;
	/** 練習用の店舗では取り込めない（顧客の一覧は、同じ事業者の店舗で共有するため） */
	isPractice: boolean;
};

export const IMPORT_STATUSES = ["draft", "previewed", "running", "done", "failed", "reverted"] as const;
export type ImportStatus = (typeof IMPORT_STATUSES)[number];

export type ImportJob = {
	id: string;
	kind: ImportTarget;
	status: ImportStatus;
	/** running のうち、取り消しを進めている */
	isReverting: boolean;
	fileName: string | null;
	createdMs: number;
	finishedMs: number | null;
	summary: PlanSummary | null;
	/** 登録が済んだ行と、登録する行 */
	progress: { done: number; total: number } | null;
	/** 登録できなかった行の数 */
	failedRows: number;
	/** この時刻まで取り消せる。取り消せない取り込みは null */
	revertUntilMs: number | null;
	/** 取り消した取り込みで、店舗が変更した・使用しているため、元に戻さなかった件数 */
	revertKeptRows: number;
};
/** 店舗の変更を残した 1 件。名前・日時は、いまの値 */
export type KeptRow = {
	rowNo: number;
	/** 予約の名前・顧客の氏名・料理名 */
	name: string | null;
	/** 予約のときだけ */
	booking: { serviceDate: string; startMs: number } | null;
	/** 残した項目の名前。使用中のため残したものは空 */
	fields: readonly string[];
};
export type ImportJobDetail = ImportJob & {
	/** 登録できなかった行。先頭の 100 件 */
	failures: readonly { rowNo: number; code: string }[];
	/** 確認の画面を開いた後に店舗が変更したため、更新しなかった項目がある行の数 */
	keptRows: number;
	/** その行と、更新しなかった項目。先頭の 100 件 */
	kept: readonly KeptRow[];
	/** 取り消しで元に戻さなかったもの（`revertKeptRows`）。先頭の 100 件 */
	revertKept: readonly KeptRow[];
	/** 料理の取り込みで、非公開で登録した（または公開の条件を満たさず、非公開のまま残した）料理の数 */
	unpublishedItems: number;
};

/** 取り込むと変わる 1 件。確認の画面に見本として出す */
export type ImportSample = {
	rowNo: number;
	/** 登録する名前（顧客名・予約名・料理名） */
	title: string;
	type: "create" | "update" | "skip";
	skipReason: SkipReason | null;
	/** 変わる項目。`from` は update のときだけ */
	fields: readonly { field: string; from: unknown; to: unknown }[];
	kept: readonly KeptField[];
};
export type ImportAsk = {
	rowNo: number;
	name: string;
	phoneE164: string | null;
	birthday: string | null;
	reason: "phone_other_name" | "email_other_name" | "name_and_birthday";
	candidates: readonly (
		| { guestId: string; name: string; phoneE164: string | null; lastVisitOn: string | null }
		| { rowNo: number; name: string; phoneE164: string | null; lastVisitOn: null }
	)[];
};
export type ImportPreview = {
	planKey: string;
	summary: PlanSummary;
	/** 店舗が選ぶ行。先頭の 200 件。残りは `answerForRest` でまとめて決める */
	asks: readonly ImportAsk[];
	/** 料理の行のうち、店舗が確認するもの。先頭の 200 件 */
	menuChecks: readonly MenuCheck[];
	samples: readonly ImportSample[];
	/** 予約と一緒に登録する顧客の数 */
	newGuests: number;
	/** 前回のファイルにあり、今回のファイルに無いもの。削除はしない */
	missing: number;
	/** 価格が税込か税抜か、ファイルに書かれていない。`priceIncludesTax` で答える */
	needsTaxAnswer: boolean;
};

/** 取り消す前に見せる件数 */
export type ImportRevertPreview = {
	remove: number;
	restore: number;
	/** 取り込みのあとに店舗が変更したため、残すもの */
	keepEdited: number;
	/** 予約・コースなどで使用しているため、残すもの */
	keepInUse: number;
	alreadyGone: number;
};

/** 422 `IMPORT_FILE_NOT_ACCEPTED` の details */
export type ImportReadProblem = { reason: ReadError; actual?: number };
