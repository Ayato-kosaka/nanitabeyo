import { CircleUserRound, Search } from "lucide-react";
import { createContext, useContext, useState, type ReactNode } from "react";
import { createPortal } from "react-dom";
import { Link, useLocation, useNavigate } from "react-router";
import { cx } from "../lib/cx";
import { setLocale, useLocale, useT } from "../lib/i18n";
import { signOut, useSession } from "../lib/session";
import { useMe, useOptionalStore, useStore } from "../lib/store";
import { setTheme, useThemeChoice, type ThemeChoice } from "../lib/theme";
import { navMessages, roleMessages } from "../nav/messages";
import { findScreen } from "../nav/screens";
import { useLedger } from "../offline";
import { Button, Dialog, LinkButton, Menu } from "../ui";
import { shellMessages } from "./messages";
import { Brand } from "./Rail";
import { ReceptionMenu } from "./ReceptionMenu";
import { OperatorButton } from "./StaffGate";
import { StoreSwitcher } from "./StoreSwitcher";

const SlotContext = createContext<HTMLElement | null>(null);

/** 画面から上の帯の真ん中へ差し込む（台帳の日付など）。スマホ幅では帯の下の段に出る */
export function TopBarSlot({ children }: { children: ReactNode }) {
	const slot = useContext(SlotContext);
	return slot ? createPortal(children, slot) : null;
}

/**
 * 上部バー。左端はサービス名（左の移動と同じ幅）、続けて店舗名・顧客の検索、右に受付状況・要対応・登録・利用者。
 * 画面ごとの差し込み（台帳の日付）は、店舗名の隣に入る。
 */
export function TopBar({
	isRailOpen,
	attention,
	addTo,
	children,
}: {
	isRailOpen: boolean;
	/** 要対応の件数。台帳を読み込むまでは null */
	attention: number | null;
	/** 予約を登録する画面。画面の中に同じボタンがあるときと、権限が無いときは渡さない */
	addTo?: string;
	children: ReactNode;
}) {
	const t = useT(navMessages);
	const { store, can, isSharedDevice } = useStore();
	const locale = useLocale();
	const canSeeInbox = can("reservation:read");
	const [slot, setSlot] = useState<HTMLElement | null>(null);
	const root = `/app/${store.id}`;
	return (
		<SlotContext value={slot}>
			<header
				// #2367 担当者のボタンが並ぶ共用の端末と、文が長い英語では、1280px 未満で短い表記にし、件数を省く
				data-tight={isSharedDevice || locale === "en" || undefined}
				className="group/bar no-print z-20 flex shrink-0 flex-wrap items-center border-b border-line bg-surface md:h-bar md:flex-nowrap">
				<Link to={root} aria-label={t("home")} className="flex h-full w-rail shrink-0 items-center max-md:hidden">
					<Brand isWide={isRailOpen} className="w-full max-xl:justify-center max-xl:px-0 max-xl:[&>:not(img)]:hidden" />
				</Link>
				<div className="flex h-bar min-w-0 items-center max-md:flex-1 max-md:pl-4 md:shrink md:pl-6 xl:pl-7">
					<StoreSwitcher />
				</div>
				<GuestSearch to={`${root}/guests`} />
				<div
					ref={setSlot}
					data-bar-slot
					className="shrink-0 items-center max-md:order-last max-md:w-full max-md:border-t max-md:border-line max-md:pr-2 max-md:pl-4 max-md:empty:hidden md:flex md:pl-3"
				/>
				<div className="ml-auto flex h-bar shrink-0 items-center gap-1.5 pr-2 md:pr-4 xl:gap-2 xl:pr-7">
					<ReceptionMenu />
					{canSeeInbox && (
						<Link
							to={`${root}/inbox`}
							data-testid="attention-count"
							className={cx(
								"inline-flex min-h-tap shrink-0 items-center gap-1.5 rounded-m px-2 text-note whitespace-nowrap hover-fine:bg-surface-2 max-md:hidden",
								// 台帳の日付と組数が入る幅では省く。左の移動の「受付管理」に同じ件数がある
								"max-lg:group-has-[[data-bar-slot]>*]/bar:hidden max-xl:group-data-tight/bar:hidden",
								attention ? "font-bold text-alert" : "text-ink-3",
							)}>
							{t(attention === null ? "attentionUnknown" : attention > 0 ? "attention" : "attentionNone", {
								n: attention ?? 0,
							})}
						</Link>
					)}
					{addTo && (
						<LinkButton to={addTo} className="max-md:hidden">
							{t("newReservation")}
						</LinkButton>
					)}
					<OperatorButton />
					<AccountMenu />
				</div>
			</header>
			{children}
		</SlotContext>
	);
}

/** 顧客の検索。入力して確定すると、顧客の一覧を同じ語で開く。1280px より狭い画面では、顧客の画面へのボタンにする */
function GuestSearch({ to }: { to: string }) {
	const t = useT(navMessages);
	const navigate = useNavigate();
	const { can, isSharedDevice, isDemo } = useStore();
	const [text, setText] = useState("");
	const screen = findScreen(to);
	if (screen?.permission && !can(screen.permission)) return null;
	if (isSharedDevice && !screen?.isOnSharedDevice) return null;
	if (isDemo && !screen?.isOnSharedDevice) return null;
	return (
		<>
			<form
				role="search"
				className="relative mx-4 max-w-[420px] min-w-0 flex-1 max-xl:hidden"
				onSubmit={(event) => {
					event.preventDefault();
					const q = text.trim();
					void navigate(q ? `${to}?q=${encodeURIComponent(q)}` : to);
					setText("");
				}}>
				<Search
					aria-hidden
					className="pointer-events-none absolute inset-y-0 left-3 my-auto size-[13px] text-ink-3"
					strokeWidth={1.75}
				/>
				<input
					type="text"
					inputMode="search"
					enterKeyHint="search"
					autoComplete="off"
					aria-label={t("searchGuests")}
					placeholder={t("searchGuestsHint")}
					value={text}
					onChange={(event) => setText(event.target.value)}
					className="h-tap w-full rounded-m border border-line bg-canvas pr-3 pl-8.5 text-input text-ink placeholder:text-ink-3"
				/>
			</form>
			<Link
				to={to}
				aria-label={t("searchGuests")}
				// 共用の端末の縦の画面で台帳を開いている間は、左の移動の「顧客」から開く（#2367）
				className="flex size-tap shrink-0 items-center justify-center rounded-m text-ink-2 hover-fine:bg-surface-2 max-md:hidden xl:hidden max-[819px]:group-data-tight/bar:group-has-[[data-bar-slot]>*]/bar:hidden">
				<Search aria-hidden className="size-5" strokeWidth={1.5} />
			</Link>
		</>
	);
}

/** 自分の設定・明るさ・言語・ログアウト */
export function AccountMenu() {
	const t = useT(navMessages);
	const shell = useT(shellMessages);
	const roles = useT(roleMessages);
	const locale = useLocale();
	const theme = useThemeChoice();
	const session = useSession();
	const navigate = useNavigate();
	const { pathname } = useLocation();
	const store = useOptionalStore();
	const me = useMe();
	const [unsent, setUnsent] = useState(0);
	const leave = async (pending: () => number, sync: () => Promise<void>) => {
		if (pending() > 0) await sync();
		if (pending() > 0) {
			setUnsent(pending());
			return;
		}
		await signOut();
		void navigate("/login");
	};
	const themes: [ThemeChoice, "themeAuto" | "themeLight" | "themeDark"][] = [
		["auto", "themeAuto"],
		["light", "themeLight"],
		["dark", "themeDark"],
	];
	const isDemo = store?.isDemo ?? false;
	const signOutItem = (onSelect: () => void) => [{ items: [{ key: "sign-out", label: t("signOut"), onSelect }] }];
	const groups = [
		...(isDemo || store?.isSharedDevice
			? []
			: [
					{
						heading: session.status === "signed_in" ? (session.email ?? undefined) : undefined,
						items: [
							{ key: "me", label: t("account"), onSelect: () => void navigate("/app/me") },
							{ key: "alerts", label: t("myAlerts"), onSelect: () => void navigate("/app/notifications") },
						],
					},
				]),
		...(isDemo
			? []
			: [
					{
						// どの画面から開いたかを問い合わせに添える。店舗や予約の ID は送らない
						items: [
							{
								key: "help",
								label: t("help"),
								onSelect: () =>
									void navigate("/app/help", { state: { from: pathname.replace(/[0-9a-f-]{36}/gi, ":id") } }),
							},
						],
					},
				]),
		{
			heading: t("theme"),
			items: themes.map(([choice, label]) => ({
				key: choice,
				label: t(label),
				isChecked: theme === choice,
				onSelect: () => setTheme(choice),
			})),
		},
		{
			heading: t("language"),
			items: (["ja", "en"] as const).map((item) => ({
				key: item,
				label: item === "ja" ? "日本語" : "English",
				isChecked: locale === item,
				onSelect: () => setLocale(item),
			})),
		},
	];
	// 担当者の名前の 1 文字目と役割。共用端末では、操作する担当者の名前が隣に出ている
	const roleName = store?.role && !isDemo && !store.isSharedDevice ? roles(store.role) : null;
	const initial = store?.isSharedDevice ? undefined : (me.data?.user.name ?? store?.actor.name)?.trim().charAt(0);
	const trigger = (
		<button
			type="button"
			aria-label={[t("account"), roleName].filter(Boolean).join(" ")}
			className="flex min-h-tap min-w-tap shrink-0 items-center justify-center gap-2 rounded-m text-note text-ink-2 hover-fine:bg-surface-2">
			{initial ? (
				<span
					aria-hidden
					className="flex size-8 items-center justify-center rounded-full bg-link-tint text-note font-bold text-link">
					{initial}
				</span>
			) : (
				<CircleUserRound aria-hidden className="size-6" strokeWidth={1.5} />
			)}
			{roleName && <span className="pr-1.5 max-xl:hidden">{roleName}</span>}
		</button>
	);
	return (
		<>
			{store && !isDemo ? (
				<WithLedgerSignOut
					render={(pending, sync) => (
						<Menu
							label={t("account")}
							align="end"
							groups={[...groups, ...signOutItem(() => void leave(pending, sync))]}
							trigger={trigger}
						/>
					)}
				/>
			) : (
				<Menu
					label={t("account")}
					align="end"
					groups={
						isDemo
							? groups
							: [
									...groups,
									...signOutItem(
										() =>
											void leave(
												() => 0,
												() => Promise.resolve(),
											),
									),
								]
					}
					trigger={trigger}
				/>
			)}
			<Dialog
				isOpen={unsent > 0}
				onClose={() => setUnsent(0)}
				title={shell("switchBlockedTitle", { n: unsent })}
				footer={
					<Button variant="primary" onClick={() => setUnsent(0)}>
						{shell("understood")}
					</Button>
				}>
				<p className="text-body">{shell("signOutBlockedBody")}</p>
			</Dialog>
		</>
	);
}

/** 店の中にいるときだけ台帳の列がある */
function WithLedgerSignOut({ render }: { render: (pending: () => number, sync: () => Promise<void>) => ReactNode }) {
	const ledger = useLedger();
	return render(() => ledger.status.get().pendingCount, ledger.requestSync);
}
