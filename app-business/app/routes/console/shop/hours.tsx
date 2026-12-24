import type { StoreHours } from "@shared/contracts/stores";
import { useSettingsQuery } from "../../../features/store-setup/api";
import { HoursForm } from "../../../features/store-setup/hours/HoursForm";
import { hoursMessages } from "../../../features/store-setup/hours/messages";
import { Loaded } from "../../../features/store-setup/SettingsPage";
import { useT } from "../../../lib/i18n";
import { useStore } from "../../../lib/store";
import { navMessages } from "../../../nav/messages";
import { Page } from "../../../ui";

export default function HoursScreen() {
	const t = useT(hoursMessages);
	const nav = useT(navMessages);
	const { store } = useStore();
	const hours = useSettingsQuery<StoreHours>(store.id, "/hours");
	return (
		<Page title={nav("hours")} lead={hours.data?.isPublic === false ? `${t("lead")}${t("notPublic")}` : t("lead")}>
			<Loaded query={hours}>{(data) => <HoursForm storeId={store.id} saved={data} />}</Loaded>
		</Page>
	);
}
