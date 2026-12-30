import { ChevronRight } from "lucide-react";
import { useState } from "react";
import { Link } from "react-router";
import { searchEntries } from "../../../features/store-setup/settings/entries";
import { SupportShare } from "../../../features/store-setup/settings/SupportShare";
import { cx } from "../../../lib/cx";
import { defineMessages, useT } from "../../../lib/i18n";
import { useStore } from "../../../lib/store";
import { navMessages } from "../../../nav/messages";
import { screenPath, tabsOf, type Screen } from "../../../nav/screens";
import { EmptyState, FilterBar, FRAME, List, ListRow, Page, SearchField, Section } from "../../../ui";

const messages = defineMessages(
	{
		search: "設定を検索",
		none: "「{text}」に一致する設定はありません",
		noneHint: "別の語句で検索するか、下の一覧から選択してください。",
		found: "検索結果",
		emptyTitle: "変更できる設定がありません",
		emptyBody: "変更が必要な場合は、店長に依頼してください。",
		"settings/reception": "受付人数・受付締切・滞在時間・確定方法",
		"settings/floor": "卓名と定員・配置図・連結できる卓",
		"settings/messages": "予約の確認や前日の通知に使用する文面",
		"settings/notifications": "通知の種類と送信先",
		"settings/staff": "名前・役割・暗証番号・店舗の端末",
		"settings/payments": "事前決済とキャンセル料",
		"settings/integrations": "外部の予約サービスとの連携",
		"settings/pos": "会計の取り込みと卓の状況の連携",
		"settings/voice": "電話の自動応答",
		"settings/ai": "ChatGPT・Claude などからの予約の操作と、接続の解除",
		"settings/import": "予約とお客様の情報の取り込み",
		page: "お客様への表示・店名と住所の変更",
		"page/basic": "電話・紹介文・支払い方法・設備",
		"page/hours": "曜日ごとの時間・ラストオーダー・祝日",
		"page/calendar": "休業日・特別営業の時間",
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
	const cards = (screens: readonly Screen[], label: string) => (
		<section className="flex flex-col gap-2.5">
			<h2 className="text-section font-bold text-ink">{label}</h2>
			<ul className="grid gap-3 sm:grid-cols-2 lg:grid-cols-3">
				{screens.map((screen) => (
					<li key={screen.path} className="flex">
						<Link
							to={screenPath(screen, store.id)}
							className={cx(
								FRAME,
								"flex min-h-tap w-full items-center gap-3 px-4 py-3.5 no-underline hover-fine:border-line-input hover-fine:bg-quiet",
							)}>
							<span className="flex min-w-0 flex-1 flex-col gap-0.5">
								<span className="text-section font-bold text-ink">{nav(screen.label)}</span>
								{screen.path in messages.ja && <span className="text-sub text-ink-3">{t(screen.path as Key)}</span>}
							</span>
							<ChevronRight aria-hidden className="size-4 shrink-0 text-ink-3" strokeWidth={1.75} />
						</Link>
					</li>
				))}
			</ul>
		</section>
	);
	if (settings.length + shop.length === 0) {
		return (
			<Page title={nav("settings")} width="form">
				<EmptyState title={t("emptyTitle")} body={t("emptyBody")} />
			</Page>
		);
	}
	return (
		<Page title={nav("settings")}>
			<FilterBar className="px-3 py-2">
				<SearchField label={t("search")} value={text} onChange={setText} className="w-full md:max-w-[480px]" />
			</FilterBar>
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
					{settings.length > 0 && cards(settings, nav("settings"))}
					{shop.length > 0 && cards(shop, nav("shop"))}
					{!isSharedDevice && can("booking_settings:write") && <SupportShare />}
				</>
			)}
		</Page>
	);
}
