import { useEffect } from "react";
import { Outlet } from "react-router";
import type { RouteHandle } from "../../root";
import { ApiProvider } from "../../lib/query";
import { setTheme } from "../../lib/theme";
import { PageTitle } from "../../ui";

export const handle: RouteHandle = { face: "ledger" };

/**
 * 提携する POS の画面の中に出る面。左の移動・上の帯・ログアウトは出さない（POS の枠が持つ）。
 * 端末に台帳の控えを残さない。明るさは POS から渡された値（?theme=dark）に合わせる。
 */
export default function EmbedLayout() {
	useEffect(() => {
		const theme = new URLSearchParams(location.search).get("theme");
		if (theme === "dark" || theme === "light") setTheme(theme);
	}, []);
	return (
		<ApiProvider>
			<PageTitle>予約台帳</PageTitle>
			<main className="min-h-dvh">
				<Outlet />
			</main>
		</ApiProvider>
	);
}
