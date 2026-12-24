import { Outlet } from "react-router";
import { ApiProvider } from "../../lib/query";
import type { RouteHandle } from "../../root";
import { PageTitle } from "../../ui";

export const handle: RouteHandle = { face: "guest" };
export const meta = () => [{ name: "robots", content: "noindex" }];

/** 客が開くページ（予約・変更・支払い）。ログインは求めない。スマホの 1 列だけで組む */
export default function GuestLayout() {
	return (
		<ApiProvider>
			<PageTitle>予約 | なに食べよ</PageTitle>
			<main className="mx-auto min-h-dvh w-full max-w-form bg-surface px-gutter pb-16">
				<Outlet />
			</main>
		</ApiProvider>
	);
}
