import { Loaded } from "../../../features/store-setup/SettingsPage";
import { useVoiceSettings } from "../../../features/voice/api";
import { settingsMessages } from "../../../features/voice/messages";
import { VoiceSettingsForm } from "../../../features/voice/VoiceSettingsForm";
import { useT } from "../../../lib/i18n";
import { useStore } from "../../../lib/store";
import { LinkButton, Page } from "../../../ui";

export default function VoiceSettingsScreen() {
	const t = useT(settingsMessages);
	const { store } = useStore();
	const settings = useVoiceSettings(store.id);
	return (
		<Page
			title={t("title")}
			lead={t("lead")}
			width="form"
			isDemo={settings.data?.phone === null}
			actions={<LinkButton to={`/app/${store.id}/calls/try`}>{t("try")}</LinkButton>}>
			<Loaded query={settings}>{(data) => <VoiceSettingsForm saved={data} />}</Loaded>
		</Page>
	);
}
