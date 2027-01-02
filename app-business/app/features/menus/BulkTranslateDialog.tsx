import type { TranslateMenuResult } from "@shared/contracts/menuReading";
import type { MenuCatalog } from "@shared/contracts/menus";
import { languagesToDraft, MENU_LANGUAGES, type MenuLanguage } from "@shared/domain/menu";
import { useRef, useState } from "react";
import { apiFetch, storePath } from "../../lib/api";
import { useT } from "../../lib/i18n";
import { useStore } from "../../lib/store";
import { Button, ChipMultiGroup, Dialog, Notice } from "../../ui";
import type { MenuEditor } from "./api";
import { listMessages } from "./listMessages";
import { menuMessages } from "./messages";
import { useTranslationFailure } from "./TranslationsField";

/**
 * すべての料理と見出しの自動翻訳。20 件ずつ実行し、進捗を表示する。
 * 途中で閉じても、翻訳済みの内容は残る（再開すると、翻訳の無いものだけが対象になる）。
 */
export function BulkTranslateDialog({
	catalog,
	editor,
	onClose,
}: {
	catalog: MenuCatalog;
	editor: MenuEditor;
	onClose: () => void;
}) {
	const t = useT(listMessages);
	const common = useT(menuMessages);
	const failure = useTranslationFailure();
	const { store, requireOperator } = useStore();
	const [languages, setLanguages] = useState<MenuLanguage[]>(["en", "zh", "ko"]);
	const [state, setState] = useState<"ready" | "running" | "done">("ready");
	const [done, setDone] = useState(0);
	const [isSample, setIsSample] = useState(false);
	const [error, setError] = useState<string | null>(null);
	const isClosed = useRef(false);
	// 残りの数は進むにつれて減るため、開始した時点の数を分母にする
	const [total, setTotal] = useState(0);
	const waiting = [
		...catalog.sections.map(({ translations }) => ({ description: null, translations })),
		...catalog.items,
	].filter((row) => languagesToDraft(row, languages).length > 0).length;

	const start = async () => {
		if (!(await requireOperator())) return;
		setState("running");
		setError(null);
		setTotal(waiting);
		setDone(0);
		let count = 0;
		try {
			for (let remaining = 1; remaining > 0 && !isClosed.current; ) {
				const result = await apiFetch<TranslateMenuResult>(storePath(store.id, "/menu-items/translations"), {
					method: "POST",
					body: { languages },
					timeoutMs: 90_000,
				});
				count += result.translated;
				remaining = result.remaining;
				setDone(count);
				setTotal(count + remaining);
				setIsSample(result.isSample);
				// 1 件も進まないまま残っている場合は、再送信しても結果が変わらない
				if (result.translated === 0) break;
			}
			setState("done");
		} catch (cause) {
			setError(failure(cause));
			setState("ready");
		} finally {
			void editor.reload();
		}
	};
	const close = () => {
		isClosed.current = true;
		onClose();
	};
	return (
		<Dialog
			isOpen
			onClose={close}
			title={t("bulkTranslateTitle")}
			footer={
				state === "done" ? (
					<Button variant="primary" onClick={close}>
						{common("close")}
					</Button>
				) : (
					<Button
						variant="primary"
						isBusy={state === "running"}
						disabledReason={state === "ready" && waiting === 0 ? t("bulkTranslateNothing") : null}
						onClick={() => void start()}>
						{t(error ? "bulkTranslateRetry" : "bulkTranslateStart")}
					</Button>
				)
			}>
			{state === "running" ? (
				<div className="flex flex-col gap-2">
					<p role="status" className="text-body font-semibold">
						{t("bulkTranslateRunning", { done, total })}
					</p>
					<progress aria-label={t("bulkTranslate")} value={done} max={total} className="h-2 w-full accent-pick" />
					<p className="text-note text-ink-3">{t("bulkTranslateKeepOpen")}</p>
				</div>
			) : state === "done" ? (
				<div role="status" className="flex flex-col gap-2 text-body">
					<p className="font-semibold">{t("bulkTranslateDone", { n: done })}</p>
					<p>{isSample ? common("autoTranslateSample") : t("bulkTranslateDoneBody")}</p>
				</div>
			) : (
				<div className="flex flex-col gap-4">
					{error && (
						<Notice tone="danger" title={done > 0 ? t("bulkTranslateStopped", { n: done }) : undefined}>
							{error}
						</Notice>
					)}
					<p className="text-body">{t("bulkTranslateBody")}</p>
					<div className="flex flex-col gap-1.5">
						<span className="text-body font-semibold">{t("bulkTranslateLanguages")}</span>
						<ChipMultiGroup
							label={t("bulkTranslateLanguages")}
							options={MENU_LANGUAGES.map((value) => ({ value, label: common(`lang_${value}`) }))}
							value={languages}
							onChange={setLanguages}
						/>
					</div>
					<p className="text-note text-ink-3">{t("bulkTranslateLive")}</p>
				</div>
			)}
		</Dialog>
	);
}
