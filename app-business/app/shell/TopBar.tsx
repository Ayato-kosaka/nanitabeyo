import { CircleUserRound } from "lucide-react";
import { createContext, useContext, useState, type ReactNode } from "react";
import { createPortal } from "react-dom";
import { useLocation, useNavigate } from "react-router";
import { setLocale, useLocale, useT } from "../lib/i18n";
import { signOut, useSession } from "../lib/session";
import { useOptionalStore } from "../lib/store";
import { setTheme, useThemeChoice, type ThemeChoice } from "../lib/theme";
import { navMessages } from "../nav/messages";
import { useLedger } from "../offline";
import { Button, Dialog, IconButton, Menu } from "../ui";
import { shellMessages } from "./messages";
import { ReceptionMenu } from "./ReceptionMenu";
import { OperatorButton } from "./StaffGate";
import { StoreSwitcher } from "./StoreSwitcher";

const SlotContext = createContext<HTMLElement | null>(null);

/** 画面から上の帯の真ん中へ差し込む（台帳の日付など）。スマホ幅では帯の下の段に出る */
export function TopBarSlot({ children }: { children: ReactNode }) {
	const slot = useContext(SlotContext);
	return slot ? createPortal(children, slot) : null;
}

export function TopBar({ children }: { children: ReactNode }) {
	const [slot, setSlot] = useState<HTMLElement | null>(null);
	return (
		<SlotContext value={slot}>
			<header className="no-print grid shrink-0 grid-cols-[minmax(0,1fr)_auto] items-center gap-x-2 border-b border-line bg-surface px-2 md:h-bar md:grid-cols-[minmax(0,auto)_minmax(0,1fr)_auto]">
				<div className="flex h-bar min-w-0 items-center">
					<StoreSwitcher />
				</div>
				<div
					ref={setSlot}
					className="min-w-0 items-center max-md:order-last max-md:col-span-2 max-md:border-t max-md:border-line max-md:empty:hidden md:flex md:justify-center"
				/>
				<div className="flex h-bar items-center gap-0.5">
					<ReceptionMenu />
					<OperatorButton />
					<AccountMenu />
				</div>
			</header>
			{children}
		</SlotContext>
	);
}

/** 自分の設定・明るさ・言語・ログアウト */
export function AccountMenu() {
	const t = useT(navMessages);
	const shell = useT(shellMessages);
	const locale = useLocale();
	const theme = useThemeChoice();
	const session = useSession();
	const navigate = useNavigate();
	const { pathname } = useLocation();
	const store = useOptionalStore();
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
	const trigger = (
		<IconButton label={t("account")}>
			<CircleUserRound aria-hidden className="size-6" strokeWidth={1.75} />
		</IconButton>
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
