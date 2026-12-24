import { MENU_LANGUAGES, type MenuLanguage, type Translations } from "@shared/domain/menu";
import { useT } from "../../lib/i18n";
import { Field, Input, Textarea } from "../../ui";
import { Disclosure } from "./Disclosure";
import { menuMessages } from "./messages";

const rtl = (language: MenuLanguage) => (language === "ar" ? "rtl" : undefined);

/** 言葉ごとの名前と説明。空の欄は «日本語のまま出る» */
export function TranslationsField({
	value,
	onChange,
	hasDescription = true,
}: {
	value: Translations;
	onChange: (value: Translations) => void;
	hasDescription?: boolean;
}) {
	const t = useT(menuMessages);
	const filled = MENU_LANGUAGES.filter((language) => value[language]?.name || value[language]?.description);
	const update = (language: MenuLanguage, part: { name?: string; description?: string }) =>
		onChange({ ...value, [language]: { ...value[language], ...part } });
	return (
		<Disclosure
			title={t("languages")}
			summary={
				filled.length === 0
					? t("languagesHint")
					: t("languagesCount", { list: filled.map((language) => t(`lang_${language}`)).join("・") })
			}>
			{MENU_LANGUAGES.map((language) => {
				const lang = t(`lang_${language}`);
				return (
					<div key={language} className="flex flex-col gap-2">
						<Field label={t("langName", { lang })}>
							<Input
								lang={language}
								dir={rtl(language)}
								maxLength={200}
								value={value[language]?.name ?? ""}
								onChange={(event) => update(language, { name: event.target.value })}
							/>
						</Field>
						{hasDescription && (
							<Field label={t("langDescription", { lang })}>
								<Textarea
									lang={language}
									dir={rtl(language)}
									maxLength={2000}
									value={value[language]?.description ?? ""}
									onChange={(event) => update(language, { description: event.target.value })}
								/>
							</Field>
						)}
					</div>
				);
			})}
		</Disclosure>
	);
}
