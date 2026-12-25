import { ImportPage } from "../../../features/store-setup/import/ImportPage";
import { importMessages } from "../../../features/store-setup/import/messages";
import { useT } from "../../../lib/i18n";
import { navMessages } from "../../../nav/messages";
import { Page } from "../../../ui";

export default function ImportScreen() {
	const t = useT(importMessages);
	const nav = useT(navMessages);
	return (
		<Page title={nav("dataImport")} lead={t("lead")}>
			<ImportPage />
		</Page>
	);
}
