import { LineDown } from "../../../features/org/LineDown";
import { CompaniesSection, SecondFactorSection, SessionsSection } from "../../../features/org/MeSections";
import { meMessages } from "../../../features/org/meMessages";
import { setLocale, useLocale, useT } from "../../../lib/i18n";
import { useSession } from "../../../lib/session";
import { setTheme, useThemeChoice, type ThemeChoice } from "../../../lib/theme";
import { navMessages } from "../../../nav/messages";
import { AccountFrame } from "../../../shell/AccountFrame";
import { ChipGroup, Facts, LinkButton, Page, Section } from "../../../ui";

export default function MySettingsScreen() {
	const t = useT(navMessages);
	const me = useT(meMessages);
	const locale = useLocale();
	const theme = useThemeChoice();
	const session = useSession();
	return (
		<AccountFrame>
			<Page title={t("account")} width="form">
				<LineDown />
				<Section title={me("login")}>
					<Facts
						items={[{ label: me("email"), value: (session.status === "signed_in" && session.email) || me("noEmail") }]}
					/>
					<div>
						<LinkButton to="/account/password">{me("password")}</LinkButton>
					</div>
				</Section>
				<SecondFactorSection />
				<SessionsSection />
				<Section
					title={t("theme")}
					description="暗い店内では「暗い」にすると見やすくなります。この端末だけの設定です。">
					<ChipGroup<ThemeChoice>
						label={t("theme")}
						value={theme}
						onChange={setTheme}
						options={[
							{ value: "auto", label: t("themeAuto") },
							{ value: "light", label: t("themeLight") },
							{ value: "dark", label: t("themeDark") },
						]}
					/>
				</Section>
				<Section title={t("language")}>
					<ChipGroup
						label={t("language")}
						value={locale}
						onChange={setLocale}
						options={[
							{ value: "ja", label: "日本語" },
							{ value: "en", label: "English" },
						]}
					/>
				</Section>
				<CompaniesSection />
			</Page>
		</AccountFrame>
	);
}
