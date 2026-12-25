import { LineDown } from "../../../features/org/LineDown";
import { CompaniesSection, SecondFactorSection, SessionsSection } from "../../../features/org/MeSections";
import { meMessages } from "../../../features/org/meMessages";
import { setLocale, useLocale, useT } from "../../../lib/i18n";
import { useSession } from "../../../lib/session";
import { setTheme, useThemeChoice, type ThemeChoice } from "../../../lib/theme";
import { navMessages } from "../../../nav/messages";
import { TransferAnswers } from "../../../features/org/OwnershipSection";
import { useWhen } from "../../../features/org/when";
import { AccountFrame } from "../../../shell/AccountFrame";
import { ChipGroup, Facts, LinkButton, Page, Section } from "../../../ui";

export default function MySettingsScreen() {
	const t = useT(navMessages);
	const me = useT(meMessages);
	const locale = useLocale();
	const theme = useThemeChoice();
	const session = useSession();
	const when = useWhen("Asia/Tokyo");
	// 共用端末には本人のアカウントが無い。店の外の画面から開かれたときは、端末の設定だけを出す
	const isPerson = session.status === "signed_in" && session.via !== "device";
	return (
		<AccountFrame hasNav>
			<Page title={t("account")} width="form">
				<LineDown />
				{isPerson && (
					<>
						<TransferAnswers when={when} />
						<Section title={me("login")}>
							<Facts items={[{ label: me("email"), value: session.email || me("noEmail") }]} />
							<div>
								<LinkButton to="/account/password">{me("password")}</LinkButton>
							</div>
						</Section>
						<SecondFactorSection />
						<SessionsSection />
					</>
				)}
				<Section
					title={t("theme")}
					description="照明を落とした店内では「暗い」を選択すると見やすくなります。設定はこの端末にのみ適用されます。">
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
				{isPerson && <CompaniesSection />}
			</Page>
		</AccountFrame>
	);
}
