import { LinkButton, EmptyState, PageTitle } from "../ui";
import { useT } from "../lib/i18n";
import { navMessages } from "../nav/messages";

export default function NotFound() {
	const t = useT(navMessages);
	return (
		<main className="flex min-h-dvh items-center justify-center">
			<PageTitle>{t("notFoundTitle")}</PageTitle>
			<EmptyState
				title={t("notFoundTitle")}
				body={t("notFoundBody")}
				action={<LinkButton to="/app">{t("goToLedger")}</LinkButton>}
			/>
		</main>
	);
}
