import type { TranslateMenuResult } from "@shared/contracts/menuReading";
import type { MenuDetail } from "@shared/contracts/menus";
import { languagesToDraft, MENU_LANGUAGES, type MenuLanguage } from "@shared/domain/menu";
import { useRef, useState } from "react";
import { apiFetch, storePath } from "../../lib/api";
import { useT } from "../../lib/i18n";
import { useStore } from "../../lib/store";
import { Button, ChipMultiGroup, Dialog, Notice } from "../../ui";
import { useMenuActions } from "./api";
import { menuMessages } from "./messages";
import { useTranslationFailure } from "./TranslationsField";

/**
 * メニュー全体の自動翻訳。20 件ずつ進めて、進み具合を見せる。
 * 途中で閉じても、そこまでの分は残る（続きは、翻訳の無い分だけが対象になる）。
 */
export function BulkTranslateDialog({ detail, onClose }: { detail: MenuDetail; onClose: () => void }) {
	const t = useT(menuMessages);
	const failure = useTranslationFailure();
	const { store, requireOperator } = useStore();
	const { refresh } = useMenuActions();
	const [languages, setLanguages] = useState<MenuLanguage[]>(["en", "zh", "ko"]);
	const [state, setState] = useState<"ready" | "running" | "done">("ready");
	const [done, setDone] = useState(0);
	const [isSample, setIsSample] = useState(false);
	const [error, setError] = useState<string | null>(null);
	const isClosed = useRef(false);
	// 進んだ分だけ減っていくので、始めた時点の数を分母にする
	const [total, setTotal] = useState(0);
	const waiting = [detail.menu, ...detail.sections, ...detail.items].filter(
		(row) =>
			languagesToDraft(
				{ description: "description" in row ? row.description : null, translations: row.translations },
				languages,
			).length > 0,
	).length;

	const start = async () => {
		if (!(await requireOperator())) return;
		setState("running");
		setError(null);
		setTotal(waiting);
		setDone(0);
		let count = 0;
		try {
			for (let remaining = 1; remaining > 0 && !isClosed.current; ) {
				const result = await apiFetch<TranslateMenuResult>(
					storePath(store.id, `/menus/${detail.menu.id}/translations`),
					{
						method: "POST",
						body: { languages },
						timeoutMs: 90_000,
					},
				);
				count += result.translated;
				remaining = result.remaining;
				setDone(count);
				setTotal(count + remaining);
				setIsSample(result.isSample);
				// 1 件も進まないまま残っているなら、もう一度送っても同じ
				if (result.translated === 0) break;
			}
			setState("done");
		} catch (cause) {
			setError(failure(cause));
			setState("ready");
		} finally {
			refresh();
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
						{t("close")}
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
					<p>{t(isSample ? "autoTranslateSample" : "bulkTranslateDoneBody")}</p>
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
							options={MENU_LANGUAGES.map((value) => ({ value, label: t(`lang_${value}`) }))}
							value={languages}
							onChange={setLanguages}
						/>
					</div>
					{detail.menu.status === "published" && <Notice tone="warn">{t("bulkTranslateLive")}</Notice>}
				</div>
			)}
		</Dialog>
	);
}
