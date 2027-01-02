import type { DraftTranslation } from "@shared/contracts/menuReading";
import {
	fillDrafts,
	languagesToDraft,
	MENU_LANGUAGES,
	type MenuLanguage,
	type Translations,
} from "@shared/domain/menu";
import { Languages } from "lucide-react";
import { useState } from "react";
import { isApiError } from "../../lib/api";
import { useT } from "../../lib/i18n";
import { Badge, Button, Field, Input, Textarea } from "../../ui";
import { failureText } from "../photos/failure";
import { failureMessages } from "../photos/messages";
import { useWrite } from "../photos/useWrite";
import { Disclosure } from "./Disclosure";
import { menuMessages } from "./messages";

const rtl = (language: MenuLanguage) => (language === "ar" ? "rtl" : undefined);
const QUIET = ["TOO_MANY_REQUESTS", "SERVICE_UNAVAILABLE", "NOT_CONFIGURED"];

/** 自動翻訳を実行できなかった理由 */
export function useTranslationFailure() {
	const t = useT(menuMessages);
	const failure = useT(failureMessages);
	return (error: unknown) => {
		const code = isApiError(error) ? (error.code ?? "") : "";
		if (code === "TOO_MANY_REQUESTS") return t("autoTranslateLimit");
		return QUIET.includes(code) ? t("autoTranslateUnavailable") : failureText(error, failure);
	};
}

/** 言語ごとの名前と説明。空の欄は、日本語で表示される */
export function TranslationsField({
	value,
	onChange,
	source,
	hasDescription = true,
	labels = { name: "langName", description: "langDescription" },
}: {
	value: Translations;
	onChange: (value: Translations) => void;
	/** 自動翻訳の元になる、入力中の日本語 */
	source: { name: string; description?: string | null };
	hasDescription?: boolean;
	labels?: { name: "langName" | "langTitle"; description: "langDescription" | "langBody" };
}) {
	const t = useT(menuMessages);
	const failure = useTranslationFailure();
	const { write, isBusy } = useWrite();
	const [note, setNote] = useState<{ text: string; isFailed?: boolean } | null>(null);
	const filled = MENU_LANGUAGES.filter((language) => value[language]?.name || value[language]?.description);
	const update = (language: MenuLanguage, part: { name?: string; description?: string }) => {
		// 変更した言語は店舗の翻訳になる。以後の自動翻訳で上書きしない
		const { isDraft: _isDraft, ...own } = value[language] ?? {};
		onChange({ ...value, [language]: { ...own, ...part } });
	};
	const translate = async () => {
		const text = { name: source.name.trim(), description: source.description?.trim() || null };
		if (text.name === "") return setNote({ text: t("autoTranslateNeedsName"), isFailed: true });
		const languages = languagesToDraft({ description: text.description, translations: value }, MENU_LANGUAGES);
		if (languages.length === 0) return setNote({ text: t("autoTranslateNone") });
		const result = await write<DraftTranslation>("POST", "/translations", { languages, ...text }, QUIET);
		if (!result.ok) return result.error ? setNote({ text: failure(result.error), isFailed: true }) : undefined;
		onChange(fillDrafts({ ...text, translations: value }, result.data.translations));
		const list = languages.map((language) => t(`lang_${language}`)).join("・");
		setNote({ text: result.data.isSample ? t("autoTranslateSample") : t("autoTranslateDone", { list }) });
	};
	return (
		<Disclosure
			title={t("languages")}
			summary={
				filled.length > 0 && t("languagesCount", { list: filled.map((language) => t(`lang_${language}`)).join("・") })
			}
			note={filled.length === 0 && t("languagesHint")}>
			<div className="flex flex-col items-start gap-1.5">
				<Button isBusy={isBusy} icon={<Languages aria-hidden className="size-5" />} onClick={() => void translate()}>
					{t("autoTranslate")}
				</Button>
				{note ? (
					<p
						role={note.isFailed ? "alert" : "status"}
						className={note.isFailed ? "text-note font-semibold text-danger" : "text-note text-ink-2"}>
						{note.text}
					</p>
				) : (
					<p className="text-note text-ink-3">{t("autoTranslateHint")}</p>
				)}
			</div>
			{MENU_LANGUAGES.map((language) => {
				const lang = t(`lang_${language}`);
				return (
					<div key={language} className="flex flex-col gap-2">
						<Field label={t(labels.name, { lang })}>
							<Input
								lang={language}
								dir={rtl(language)}
								maxLength={200}
								value={value[language]?.name ?? ""}
								onChange={(event) => update(language, { name: event.target.value })}
							/>
						</Field>
						{hasDescription && (
							<Field label={t(labels.description, { lang })}>
								<Textarea
									lang={language}
									dir={rtl(language)}
									maxLength={2000}
									value={value[language]?.description ?? ""}
									onChange={(event) => update(language, { description: event.target.value })}
								/>
							</Field>
						)}
						{value[language]?.isDraft && (
							<span>
								<Badge>{t("autoTranslated")}</Badge>
							</span>
						)}
					</div>
				);
			})}
		</Disclosure>
	);
}
