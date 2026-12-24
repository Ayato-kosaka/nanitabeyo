import { ChevronLeft } from "lucide-react";
import type { ReactNode } from "react";
import { Link } from "react-router";
import { PageTitle } from "../ui";
import { AccountMenu } from "./TopBar";

/** 店の中に入る前の画面（店を選ぶ・自分の設定・会社）の枠。左の移動は無い */
export function AccountFrame({ children, backTo }: { children: ReactNode; backTo?: { to: string; label: string } }) {
	return (
		<div className="flex min-h-dvh flex-col">
			<PageTitle>なに食べよ 店舗管理画面</PageTitle>
			<header className="no-print flex h-bar shrink-0 items-center justify-between border-b border-line bg-surface px-3">
				{backTo ? (
					<Link to={backTo.to} className="flex min-h-tap items-center gap-1 pr-3 text-body font-semibold">
						<ChevronLeft aria-hidden className="size-5" />
						{backTo.label}
					</Link>
				) : (
					<Link to="/app" className="flex min-h-tap items-center gap-2 px-1 text-body font-bold">
						<img src="/icons/icon-192.png" alt="" width={28} height={28} className="rounded-s" />
						なに食べよ <span className="font-normal text-ink-3">店舗管理画面</span>
					</Link>
				)}
				<AccountMenu />
			</header>
			<main id="main" className="flex-1">
				{children}
			</main>
		</div>
	);
}
