import { useState } from "react";
import { searchEntries } from "../../../features/store-setup/settings/entries";
import { SupportShare } from "../../../features/store-setup/settings/SupportShare";
import { defineMessages, useT } from "../../../lib/i18n";
import { useStore } from "../../../lib/store";
import { navMessages } from "../../../nav/messages";
import { screenPath, tabsOf, type Screen } from "../../../nav/screens";
import { EmptyState, List, ListRow, Page, SearchField, Section } from "../../../ui";

const messages = defineMessages(
	{
		search: "設定を検索",
		none: "「{text}」に一致する設定はありません",
		noneHint: "別の言葉で検索するか、下の一覧から選択してください。",
		found: "検索結果",
		emptyTitle: "変更できる設定がありません",
		emptyBody: "変更が必要な場合は、店長に依頼してください。",
		"settings/reception": "受ける人数・締切・滞在時間・確定方法",
		"settings/floor": "卓の名前と定員・配置図・連結できる卓",
		"settings/messages": "予約の確認や前日の連絡に使う文面",
		"settings/notifications": "通知の種類と送信先",
		"settings/staff": "名前・役割・暗証番号・店舗の端末",
		"settings/payments": "事前決済とキャンセル料",
		"settings/integrations": "外部の予約サービスとの連携",
		"settings/voice": "電話の自動応答",
		"settings/ai": "ChatGPT・Claude などからの予約の操作と、接続の解除",
		"settings/import": "予約とお客様の情報の取り込み",
		page: "お客様への表示・店名と住所の変更",
		"page/basic": "電話・紹介文・支払い方法・設備",
		"page/hours": "曜日ごとの時間・ラストオーダー・祝日",
		"page/calendar": "臨時休業・特別営業の時間",
		links: "予約ページの URL と QR コード",
	},
	{ search: "Search settings", emptyTitle: "No settings available for your role" },
);
type Key = keyof (typeof messages)["ja"];
const SHOP_PATHS = ["page", "page/basic", "page/hours", "page/calendar", "links"];

/** 設定の一覧。画面を足すと nav/screens.ts から自動で並ぶ。«お店» の側にあるものも、ここから探せる */
export default function SettingsIndexScreen() {
	const t = useT(messages);
	const nav = useT(navMessages);
	const { store, can, isSharedDevice, isDemo } = useStore();
	const [text, setText] = useState("");
	const access = { can, isSharedDevice, isDemo, features: store.features };
	const settings = tabsOf("settings", access).filter((screen) => screen.path !== "settings");
	const shop = tabsOf("shop", access).filter((screen) => SHOP_PATHS.includes(screen.path));
	const found = searchEntries(text, store.id, access);
	const isSearching = text.trim() !== "";
	const rows = (screens: readonly Screen[], label: string) => (
		<List label={label}>
			{screens.map((screen) => (
				<ListRow
					key={screen.path}
					to={screenPath(screen, store.id)}
					title={nav(screen.label)}
					description={screen.path in messages.ja ? t(screen.path as Key) : undefined}
				/>
			))}
		</List>
	);
	if (settings.length + shop.length === 0) {
		return (
			<Page title={nav("settings")} width="form">
				<EmptyState title={t("emptyTitle")} body={t("emptyBody")} />
			</Page>
		);
	}
	return (
		<Page title={nav("settings")} width="form">
			<SearchField label={t("search")} value={text} onChange={setText} className="mb-6" />
			{isSearching && (
				<Section title={found.length > 0 ? t("found") : undefined}>
					<div aria-live="polite">
						{found.length > 0 ? (
							<List label={t("found")}>
								{found.map((entry) => (
									<ListRow key={entry.title} to={entry.to} title={entry.title} description={nav(entry.screenLabel)} />
								))}
							</List>
						) : (
							<>
								<p className="text-body font-semibold">{t("none", { text: text.trim() })}</p>
								<p className="text-note text-ink-3">{t("noneHint")}</p>
							</>
						)}
					</div>
				</Section>
			)}
			{(!isSearching || found.length === 0) && (
				<>
					{settings.length > 0 && <Section title={nav("settings")}>{rows(settings, nav("settings"))}</Section>}
					{shop.length > 0 && <Section title={nav("shop")}>{rows(shop, nav("shop"))}</Section>}
					{!isSharedDevice && can("booking_settings:write") && <SupportShare />}
				</>
			)}
		</Page>
	);
}
