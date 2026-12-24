import { verifyMessages } from "../../../features/store-setup/verify/messages";
import { VerifyPanel } from "../../../features/store-setup/verify/VerifyPanel";
import { useT } from "../../../lib/i18n";
import { useStore } from "../../../lib/store";
import { navMessages } from "../../../nav/messages";
import { Page } from "../../../ui";

export default function VerifyScreen() {
	const t = useT(verifyMessages);
	const nav = useT(navMessages);
	const { store } = useStore();
	return (
		<Page
			title={nav("verify")}
			lead={t("lead")}
			width="form"
			backTo={{ to: `/app/${store.id}/page`, label: nav("page") }}>
			<VerifyPanel storeId={store.id} timeZone={store.timeZone} />
		</Page>
	);
}
