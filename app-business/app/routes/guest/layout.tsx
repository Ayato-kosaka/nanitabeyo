import { Outlet } from "react-router";
import { GuestHeader } from "../../features/guest/GuestHeader";
import { ApiProvider } from "../../lib/query";
import type { RouteHandle } from "../../root";

export const handle: RouteHandle = { face: "guest" };
export const meta = () => [
	{ name: "robots", content: "noindex" },
	// 予約を開く鍵が URL に入っている。地図や電話のリンク先へ、来た道を渡さない
	{ name: "referrer", content: "no-referrer" },
	{ title: "予約 | なに食べよ" },
];

/** 客が開くページ（予約・変更・支払い）。ログインは求めない。スマホの 1 列だけで組む */
export default function GuestLayout() {
	return (
		<ApiProvider>
			<main className="mx-auto min-h-dvh w-full max-w-form bg-surface px-gutter">
				<GuestHeader />
				<Outlet />
			</main>
		</ApiProvider>
	);
}
