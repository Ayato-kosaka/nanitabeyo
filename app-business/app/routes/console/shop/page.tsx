import type { StorePage } from "@shared/contracts/stores";
import { useSettingsQuery } from "../../../features/store-setup/api";
import { pageMessages } from "../../../features/store-setup/page/messages";
import { ShopPage } from "../../../features/store-setup/page/ShopPage";
import { Loaded } from "../../../features/store-setup/SettingsPage";
import { useT } from "../../../lib/i18n";
import { useStore } from "../../../lib/store";
import { navMessages } from "../../../nav/messages";
import { Page } from "../../../ui";

export default function ShopPageScreen() {
	const t = useT(pageMessages);
	const nav = useT(navMessages);
	const { store } = useStore();
	const page = useSettingsQuery<StorePage>(store.id, "/page");
	return (
		<Page title={nav("page")} lead={t("lead")}>
			<Loaded query={page}>{(data) => <ShopPage page={data} />}</Loaded>
		</Page>
	);
}
