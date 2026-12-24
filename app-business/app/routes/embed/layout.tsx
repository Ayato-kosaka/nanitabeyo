import { useEffect } from "react";
import { Outlet, useMatch } from "react-router";
import type { RouteHandle } from "../../root";
import { EmbedFrame } from "../../features/partner/embed/EmbedFrame";
import { ApiProvider } from "../../lib/query";
import { PageTitle } from "../../ui";

export const handle: RouteHandle = { face: "ledger" };

/**
 * 提携する POS の画面の中に出る面。左の移動・上の帯・ログアウトは出さない（POS の枠が持つ）。
 * 端末に台帳の控えを残さない。明るさは POS から渡された値（?theme=dark）に合わせる。
 */
export default function EmbedLayout() {
	const isLaunching = useMatch("/embed/c/:connectionId") !== null;
	useEffect(() => {
		const theme = new URLSearchParams(location.search).get("theme");
		// 店舗の台帳で選んだ配色（この端末の設定）は書き換えない
		if (theme === "dark" || theme === "light") document.documentElement.dataset.theme = theme;
	}, []);
	return (
		<ApiProvider>
			<PageTitle>予約台帳</PageTitle>
			<main className="min-h-dvh">
				{isLaunching ? (
					<Outlet />
				) : (
					<EmbedFrame>
						<Outlet />
					</EmbedFrame>
				)}
			</main>
		</ApiProvider>
	);
}
