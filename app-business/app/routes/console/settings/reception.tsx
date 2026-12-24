import type { StoreReception } from "@shared/contracts/stores";
import { useSettingsQuery } from "../../../features/store-setup/api";
import { receptionMessages } from "../../../features/store-setup/reception/messages";
import { ReceptionForm } from "../../../features/store-setup/reception/ReceptionForm";
import { Loaded } from "../../../features/store-setup/SettingsPage";
import { useT } from "../../../lib/i18n";
import { useStore } from "../../../lib/store";
import { navMessages } from "../../../nav/messages";
import { Page } from "../../../ui";

export default function ReceptionSettingsScreen() {
	const t = useT(receptionMessages);
	const nav = useT(navMessages);
	const { store } = useStore();
	const reception = useSettingsQuery<StoreReception>(store.id, "/reception");
	return (
		<Page title={nav("reception")} lead={t("lead")}>
			<Loaded query={reception}>{(data) => <ReceptionForm saved={data} />}</Loaded>
		</Page>
	);
}
