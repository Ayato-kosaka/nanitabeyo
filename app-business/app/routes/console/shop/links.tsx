import type { StoreLinks } from "@shared/contracts/stores";
import { useSettingsQuery } from "../../../features/store-setup/api";
import { LinksView } from "../../../features/store-setup/links/LinksView";
import { linkMessages } from "../../../features/store-setup/links/messages";
import { Loaded } from "../../../features/store-setup/SettingsPage";
import { useT } from "../../../lib/i18n";
import { useStore } from "../../../lib/store";
import { navMessages } from "../../../nav/messages";
import { Page } from "../../../ui";

export default function LinksScreen() {
	const t = useT(linkMessages);
	const nav = useT(navMessages);
	const { store } = useStore();
	const links = useSettingsQuery<StoreLinks>(store.id, "/booking-links");
	return (
		<Page title={nav("links")} lead={t("lead")}>
			<Loaded query={links}>{(data) => <LinksView links={data} />}</Loaded>
		</Page>
	);
}
