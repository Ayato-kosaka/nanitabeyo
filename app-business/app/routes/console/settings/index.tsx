import { useT } from "../../../lib/i18n";
import { useStore } from "../../../lib/store";
import { navMessages } from "../../../nav/messages";
import { screenPath, tabsOf } from "../../../nav/screens";
import { EmptyState, List, ListRow, Page } from "../../../ui";

/** 設定の一覧。画面を足すと nav/screens.ts から自動で並ぶ */
export default function SettingsIndexScreen() {
	const t = useT(navMessages);
	const { store, can, isSharedDevice, isDemo } = useStore();
	const screens = tabsOf("settings", { can, isSharedDevice, isDemo }).filter((screen) => screen.path !== "settings");
	return (
		<Page title={t("settings")} width="form">
			{screens.length > 0 ? (
				<List label={t("settings")}>
					{screens.map((screen) => (
						<ListRow key={screen.path} to={screenPath(screen, store.id)} title={t(screen.label)} />
					))}
				</List>
			) : (
				<EmptyState
					title="いまの役割で変えられる設定はありません"
					body="変えたいことがあれば、店長に頼んでください。"
				/>
			)}
		</Page>
	);
}
