import type { StorePage } from "@shared/contracts/stores";
import { useSettingsQuery } from "../../../features/store-setup/api";
import { BasicForm } from "../../../features/store-setup/page/BasicForm";
import { basicMessages } from "../../../features/store-setup/page/messages";
import { Loaded } from "../../../features/store-setup/SettingsPage";
import { useT } from "../../../lib/i18n";
import { useStore } from "../../../lib/store";
import { navMessages } from "../../../nav/messages";
import { Page } from "../../../ui";

export default function ShopBasicScreen() {
	const t = useT(basicMessages);
	const nav = useT(navMessages);
	const { store } = useStore();
	const page = useSettingsQuery<StorePage>(store.id, "/page");
	return (
		<Page title={nav("pageBasic")} lead={t("lead")} width="form">
			<Loaded query={page}>{(data) => <BasicForm page={data} />}</Loaded>
		</Page>
	);
}
