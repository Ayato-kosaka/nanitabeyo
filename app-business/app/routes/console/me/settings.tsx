import { useState } from "react";
import { useT } from "../../../lib/i18n";
import { setLocale, useLocale } from "../../../lib/i18n";
import { requestSecondFactor, useSession } from "../../../lib/session";
import { useMe } from "../../../lib/store";
import { setTheme, useThemeChoice, type ThemeChoice } from "../../../lib/theme";
import { navMessages } from "../../../nav/messages";
import { AccountFrame } from "../../../shell/AccountFrame";
import { shellMessages } from "../../../shell/messages";
import { Button, ChipGroup, Facts, LinkButton, Page, Section } from "../../../ui";

export default function MySettingsScreen() {
	const t = useT(navMessages);
	const locale = useLocale();
	const theme = useThemeChoice();
	const session = useSession();
	return (
		<AccountFrame>
			<Page title={t("account")} width="form">
				<Section title="ログイン">
					<Facts
						items={[{ label: "メール", value: session.status === "signed_in" ? (session.email ?? "登録なし") : "" }]}
					/>
					<div>
						<LinkButton to="/account/password">パスワードを変える</LinkButton>
					</div>
				</Section>
				<SecondFactorSection />
				<Section title={t("theme")} description="暗い店内では «暗い» が見やすくなります。この端末だけに効きます。">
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
			</Page>
		</AccountFrame>
	);
}

function SecondFactorSection() {
	const t = useT(shellMessages);
	const me = useMe();
	const factor = me.data?.secondFactor;
	const [isBusy, setIsBusy] = useState(false);
	if (!factor) return null;
	const set = async () => {
		setIsBusy(true);
		// 入れ替えは、いまの認証アプリを持っている人だけができる
		const isAllowed = !factor.isEnrolled || (await requestSecondFactor("verify"));
		if (isAllowed && (await requestSecondFactor("setup"))) await me.refetch();
		setIsBusy(false);
	};
	return (
		<Section title={t("factorSection")}>
			<Facts items={[{ label: t("factorSection"), value: factor.isEnrolled ? t("factorOn") : t("factorOff") }]} />
			<div>
				<Button isBusy={isBusy} onClick={() => void set()}>
					{factor.isEnrolled ? t("factorReplace") : t("factorSet")}
				</Button>
			</div>
		</Section>
	);
}
