import { useContext, useEffect, type ReactNode } from "react";
import {
	Links,
	Meta,
	Outlet,
	Scripts,
	ScrollRestoration,
	isRouteErrorResponse,
	useMatches,
	type LinksFunction,
} from "react-router";
import type { Route } from "./+types/root";
import "./app.css";
import { env } from "./lib/env";
import { restoreLocale, useLocale, useT } from "./lib/i18n";
import { logException, watchExceptions } from "./lib/log";
import { onBeforeSignOut, startSession } from "./lib/session";
import { restoreTheme, THEME_BOOT_SCRIPT } from "./lib/theme";
import { navMessages } from "./nav/messages";
import { SpaShellContext } from "./spaShell";
import { Button, EmptyState, Toaster } from "./ui";
import { uiMessages } from "./ui/messages";

export type Face = "ledger" | "guest" | "lp-b";
/**
 * ルートが選ぶもの。`export const handle: RouteHandle = { face: "lp-b", isStatic: true }`
 * isStatic: JS を載せない。押すと動くものを置いたページでは付けない。
 */
export type RouteHandle = { face?: Face; isStatic?: boolean };

export const links: LinksFunction = () => [
	{ rel: "icon", href: "/favicon.ico", sizes: "any" },
	{ rel: "icon", href: "/icons/favicon-32.png", type: "image/png", sizes: "32x32" },
	{ rel: "apple-touch-icon", href: "/icons/apple-touch-icon.png" },
	{ rel: "manifest", href: "/manifest.webmanifest" },
];

export function Layout({ children }: { children: ReactNode }) {
	const matches = useMatches();
	const handles = useContext(SpaShellContext) ? [] : matches.map((match) => match.handle as RouteHandle | undefined);
	const face = handles.findLast((handle) => handle?.face)?.face ?? "ledger";
	const isStatic = handles.some((handle) => handle?.isStatic);
	return (
		// 配色は最初の 1 枚の前に head の小さな処理が付けるので、作り置きの HTML と違ってよい
		<html lang="ja" data-face={face} suppressHydrationWarning>
			<head>
				<meta charSet="utf-8" />
				<meta name="viewport" content="width=device-width, initial-scale=1, viewport-fit=cover" />
				<meta name="format-detection" content="telephone=no" />
				<Meta />
				<Links />
				{!isStatic && <script dangerouslySetInnerHTML={{ __html: THEME_BOOT_SCRIPT }} />}
			</head>
			<body>
				{children}
				{!isStatic && (
					<>
						<ScrollRestoration />
						<Scripts />
					</>
				)}
			</body>
		</html>
	);
}

export default function Root() {
	const locale = useLocale();
	const isGuest = useMatches().some((match) => (match.handle as RouteHandle | undefined)?.face === "guest");
	useEffect(() => restoreLocale(isGuest ? "guest" : "store"), [isGuest]);
	useEffect(() => {
		startSession();
		// 台帳を開いていない画面（会社の設定など）でログアウトしても、端末に台帳を残さない
		const stopForgetting = onBeforeSignOut(async ({ isRevoked }) => {
			const { removeAllDisks, removeOtherDisks } = await import("./offline/disk");
			await (isRevoked ? removeAllDisks() : removeOtherDisks(null, null));
		});
		const stopTheme = restoreTheme();
		const stopWatching = watchExceptions();
		return () => {
			stopForgetting();
			stopTheme();
			stopWatching();
		};
	}, []);
	useEffect(() => {
		document.documentElement.lang = locale;
	}, [locale]);
	return (
		<>
			<Outlet />
			<Toaster />
		</>
	);
}

/** 殻だけの HTML（__spa-fallback.html）に入る。何も書かない方が、開いた瞬間のちらつきが無い */
export function HydrateFallback() {
	return null;
}

export function ErrorBoundary({ error }: Route.ErrorBoundaryProps) {
	const t = useT(navMessages);
	const ui = useT(uiMessages);
	const isNotFound = isRouteErrorResponse(error) && error.status === 404;
	useEffect(() => {
		if (!isNotFound) logException(error, "route");
	}, [error, isNotFound]);
	return (
		<main className="flex min-h-dvh items-center justify-center">
			<EmptyState
				title={isNotFound ? t("notFoundTitle") : ui("errorTitle")}
				body={isNotFound ? t("notFoundBody") : ui("errorUnknown", { id: env.commit.slice(0, 8) })}
				action={<Button onClick={() => location.reload()}>{ui("retry")}</Button>}
			/>
		</main>
	);
}
