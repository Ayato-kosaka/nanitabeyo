import { ChevronDown, Globe } from "lucide-react";
import { GUEST_LOCALES, setLocale, useLocale, type Locale } from "../../lib/i18n";
import { useGuestT } from "./format";

/** 言語の名前は、その言語で書く（読めない言語で書かれた自分の国の名前は見つけられない） */
const NAMES: Record<Locale, string> = {
	ja: "日本語",
	en: "English",
	"zh-Hant": "繁體中文",
	"zh-Hans": "简体中文",
	ko: "한국어",
};

/** 客のページの上の帯。店の名前は中身が出す。ここは «どのサービスか» と言語だけ */
export function GuestHeader() {
	const t = useGuestT();
	const locale = useLocale();
	return (
		<header className="flex h-12 items-center justify-between border-b border-line">
			<span className="text-note font-bold text-ink-3">なに食べよ</span>
			<label className="relative -mr-2 inline-flex min-h-tap items-center gap-1.5 rounded-m px-2 text-note font-semibold text-ink-2 focus-within:outline-2 focus-within:outline-focus hover-fine:bg-surface-2">
				<Globe aria-hidden className="size-4" />
				<span aria-hidden>{NAMES[locale]}</span>
				<ChevronDown aria-hidden className="size-4 text-ink-3" />
				{/* 端末の選び方をそのまま使う。見た目だけを自分で描く */}
				<select
					aria-label={t("language")}
					value={locale}
					onChange={(event) => setLocale(event.target.value as Locale, "guest")}
					className="absolute inset-0 cursor-pointer text-input opacity-0">
					{GUEST_LOCALES.map((item) => (
						<option key={item} value={item} lang={item}>
							{NAMES[item]}
						</option>
					))}
				</select>
			</label>
		</header>
	);
}
