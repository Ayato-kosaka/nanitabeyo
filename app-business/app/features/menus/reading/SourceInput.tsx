import { MAX_READING_PHOTOS } from "@shared/contracts/menuReading";
import { decodeBytes, templateCsv } from "@shared/domain/import";
import type { TaxToday } from "@shared/domain/menu";
import { ClipboardPaste, FileUp, Upload } from "lucide-react";
import { useRef, useState } from "react";
import { cx } from "../../../lib/cx";
import { useT } from "../../../lib/i18n";
import { Button, Field, Textarea } from "../../../ui";
import { downloadCsv } from "../../store-setup/import/SourcePicker";
import { Panel } from "../Panel";
import { ACCEPT, kindOf, MAX_FILE_MB, problemOf, tableProblem, type FileProblem } from "./files";
import { readingMessages } from "./messages";
import { SourceList } from "./SourceList";
import { openPastedTable, openTable, rowsOfText } from "./sources";
import { TableSheet, type PickedTable } from "./TableSheet";
import type { PhotoInput, Reading } from "./useReading";
import { readWorkbook, WorkbookError } from "./xlsx";

type Problem = { name: string; reason: FileProblem };

/**
 * 写真・ファイルの選択と、文章・表の貼り付け。形式の判定は自動で行う。
 * 読み取りの開始後は、読み取り元の一覧と追加の操作に切り替える（複数のファイルの途中で切り替わるため、同じ部品で扱う）。
 */
export function SourceInput({ reading, tax }: { reading: Reading; tax: TaxToday }) {
	const t = useT(readingMessages);
	const input = useRef<HTMLInputElement>(null);
	const [text, setText] = useState("");
	const [textError, setTextError] = useState<string | null>(null);
	const [isTextOpen, setIsTextOpen] = useState(false);
	const [problems, setProblems] = useState<readonly Problem[]>([]);
	/** 開いているファイル。PDF はページごとに進み具合を表示する */
	const [opening, setOpening] = useState<string | null>(null);
	/** 列の対応を確認する表。複数のファイルを選択した場合は、1 つずつ確認する */
	const [tables, setTables] = useState<readonly PickedTable[]>([]);
	/** 中の要素へ移動するたびに dragleave が発生するため、深さで判定する */
	const [dragDepth, setDragDepth] = useState(0);
	const hasSources = reading.sources.length > 0;

	const addText = (name: string, content: string) =>
		reading.addRows({ kind: "text", label: name }, (context) => rowsOfText(content, context));

	const openFile = async (file: File, room: number): Promise<{ photos: PhotoInput[]; over: number } | null> => {
		const kind = kindOf(file);
		if (kind === "photo") return { photos: [{ file }], over: 0 };
		const bytes = new Uint8Array(await file.arrayBuffer());
		if (kind === "pdf") {
			const { pdfToImages, PdfError } = await import("./pdf").catch(() => {
				throw new SourceError("offline");
			});
			try {
				const { images, pages } = await pdfToImages(bytes, Math.max(0, room), (done, total) =>
					setOpening(t("pdfPreparing", { name: file.name, done, total })),
				);
				return {
					photos: images.map((image, index) => ({
						file: new File([image], `${file.name}-${index + 1}.jpg`, { type: "image/jpeg" }),
						label: t("pdfPage", { name: file.name, n: index + 1 }),
					})),
					over: pages - images.length,
				};
			} catch (error) {
				throw new SourceError(error instanceof PdfError ? error.reason : "broken");
			}
		}
		if (kind === "workbook") {
			const sheets = await readWorkbook(bytes);
			const first = sheets.map(({ text: content }) => ({ content, result: openTable(content) }));
			const best =
				first.find(({ result }) => result.ok && result.opened.columns.some(({ field }) => field === "name")) ??
				first.find(({ result }) => result.ok);
			if (!best?.result.ok) throw new SourceError("empty");
			const { content, result } = best;
			setTables((all) => [
				...all,
				{ id: crypto.randomUUID(), name: file.name, sheets, content, opened: result.opened },
			]);
			return null;
		}
		const result = openTable(bytes);
		const hasName = result.ok && result.opened.columns.some(({ field }) => field === "name");
		// 文章のファイル（.txt）は、表として読めない場合に 1 行 1 品として読む
		if (kind === "text" && !hasName) {
			if (addText(file.name, decodeBytes(bytes).text) === 0) throw new SourceError("empty");
			return null;
		}
		if (!result.ok) throw new SourceError(tableProblem(result.reason));
		setTables((all) => [
			...all,
			{ id: crypto.randomUUID(), name: file.name, sheets: [], content: bytes, opened: result.opened },
		]);
		return null;
	};
	const pick = async (chosen: readonly File[]) => {
		const found: Problem[] = [];
		const photos: PhotoInput[] = [];
		let over = 0;
		setProblems([]);
		for (const file of chosen) {
			const reason = problemOf(file);
			if (reason) {
				found.push({ name: file.name, reason });
				continue;
			}
			if (kindOf(file) !== "photo") setOpening(t("filePreparing", { name: file.name }));
			try {
				const opened = await openFile(file, reading.room - photos.length);
				photos.push(...(opened?.photos ?? []));
				over += opened?.over ?? 0;
			} catch (error) {
				const isKnown = error instanceof SourceError || error instanceof WorkbookError;
				found.push({ name: file.name, reason: isKnown ? error.reason : "broken" });
			}
		}
		setOpening(null);
		setProblems(found);
		if (photos.length > 0 || over > 0) reading.addPhotos(photos, over);
	};
	const paste = () => {
		if (text.trim() === "") return setTextError(t("textEmpty"));
		const names = new Set(reading.sources.map(({ label }) => label));
		let name = t("textName");
		for (let n = 2; names.has(name); n += 1) name = t("textNameMore", { n });
		const table = openPastedTable(text);
		if (table) {
			setTables((all) => [...all, { id: crypto.randomUUID(), name, sheets: [], content: text, opened: table }]);
		} else if (addText(name, text) === 0) return setTextError(t("textNone"));
		setTextError(null);
		setText("");
		setIsTextOpen(false);
	};
	const [table] = tables;
	const closeTable = () => setTables((all) => all.slice(1));

	const picker = (
		<input
			ref={input}
			type="file"
			accept={ACCEPT}
			multiple
			aria-label={t("pick")}
			className="hidden"
			onChange={(event) => {
				void pick([...(event.target.files ?? [])]);
				// 同じファイルを再度選択しても動作するように
				event.target.value = "";
			}}
		/>
	);
	const status = (
		<div className="flex flex-col gap-1.5 empty:hidden">
			{opening && (
				<p role="status" className="text-body font-semibold">
					{opening}
				</p>
			)}
			{problems.length > 0 && (
				<ul role="alert" className="flex flex-col gap-1 text-note font-semibold text-danger">
					{problems.map(({ name, reason }, index) => (
						<li key={index} className="[overflow-wrap:anywhere]">
							{name}: {t(`file_${reason}`, { max: MAX_FILE_MB })}
						</li>
					))}
				</ul>
			)}
			{reading.dropped > 0 && (
				<p role="alert" className="text-note font-semibold text-danger">
					{t("dropped", { n: reading.dropped })}
				</p>
			)}
		</div>
	);
	const textField = (
		<div className="flex flex-col items-start gap-3">
			<Field label={t("textLabel")} hint={t("textHint")} error={textError} className="w-full">
				<Textarea
					className="max-h-[50dvh] min-h-40 overflow-y-auto"
					placeholder={t("textPlaceholder")}
					value={text}
					onChange={(event) => {
						setText(event.target.value);
						setTextError(null);
					}}
				/>
			</Field>
			<Button onClick={paste}>{t("textRead")}</Button>
		</div>
	);
	const sheet = table && (
		<TableSheet
			key={table.id}
			picked={table}
			tax={tax}
			onClose={closeTable}
			onAdd={(read, note) => {
				reading.addRows({ kind: "table", label: table.name, note }, read);
				closeTable();
			}}
		/>
	);

	if (hasSources) {
		return (
			<Panel title={t("sources")}>
				<div className="@container flex flex-col gap-4">
					{picker}
					<SourceList reading={reading} />
					{!reading.isReading && (
						<div className="flex flex-wrap gap-2">
							<Button
								icon={<FileUp aria-hidden className="size-5" />}
								isBusy={opening !== null}
								onClick={() => input.current?.click()}>
								{t("pickMore")}
							</Button>
							<Button
								icon={<ClipboardPaste aria-hidden className="size-5" />}
								aria-expanded={isTextOpen}
								onClick={() => setIsTextOpen(!isTextOpen)}>
								{t("textOpen")}
							</Button>
						</div>
					)}
					{status}
					{isTextOpen && textField}
					{sheet}
				</div>
			</Panel>
		);
	}
	const isOver = dragDepth > 0;
	return (
		<div className="@container">
			{picker}
			<div className="grid items-stretch gap-4 @min-[760px]:grid-cols-2">
				<Panel title={t("fileTitle")}>
					<div
						role="group"
						aria-label={t("fileTitle")}
						className="flex h-full flex-col gap-3"
						onDragEnter={(event) => {
							if (event.dataTransfer.types.includes("Files")) setDragDepth((depth) => depth + 1);
						}}
						onDragLeave={() => setDragDepth((depth) => Math.max(0, depth - 1))}
						onDragOver={(event) => event.dataTransfer.types.includes("Files") && event.preventDefault()}
						onDrop={(event) => {
							if (!event.dataTransfer.types.includes("Files")) return;
							event.preventDefault();
							setDragDepth(0);
							void pick([...event.dataTransfer.files]);
						}}>
						<div
							className={cx(
								"flex min-h-52 flex-1 flex-col items-center justify-center gap-2.5 rounded-m border border-dashed border-line-input px-4 py-6 text-center",
								isOver ? "bg-surface-3" : "bg-surface-2",
							)}>
							<Upload aria-hidden className="size-6 text-ink-3 pointer-coarse:hidden" />
							<p className="text-body font-semibold pointer-coarse:hidden">{t("drop")}</p>
							<Button variant="primary" isBusy={opening !== null} onClick={() => input.current?.click()}>
								{t("pick")}
							</Button>
							<p className="text-note text-ink-3">{t("formats")}</p>
						</div>
						{status}
						<p className="text-note text-ink-3">{t("limit", { n: MAX_READING_PHOTOS })}</p>
					</div>
				</Panel>
				<Panel title={t("textTitle")}>{textField}</Panel>
			</div>
			<div className="flex flex-col items-start gap-4 px-1 pt-5">
				<section className="flex flex-col gap-1">
					<h2 className="text-body font-bold">{t("tipsTitle")}</h2>
					<ol className="list-decimal pl-5 text-note text-ink-2">
						{(["tip1", "tip2", "tip3"] as const).map((tip) => (
							<li key={tip}>{t(tip)}</li>
						))}
					</ol>
				</section>
				<p className="text-note text-ink-3">{t("allergy")}</p>
				<Button variant="quiet" className="-ml-4" onClick={() => downloadCsv(templateCsv("menus"), t("templateFile"))}>
					{t("template")}
				</Button>
			</div>
			{sheet}
		</div>
	);
}

class SourceError extends Error {
	constructor(readonly reason: FileProblem) {
		super(reason);
	}
}
