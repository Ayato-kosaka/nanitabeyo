import type { ReactNode } from "react";
import { Link } from "react-router";
import { PageTitle } from "../../ui";

/** 入る前の画面の枠。背景に絵や色を敷かず、入力だけを置く */
export function AuthFrame({ title, lead, children }: { title: string; lead?: ReactNode; children: ReactNode }) {
	return (
		<div className="flex min-h-dvh flex-col bg-surface">
			<PageTitle>{`${title} | なに食べよ 店舗管理画面`}</PageTitle>
			<header className="px-gutter py-3">
				<Link to="/" reloadDocument className="inline-flex min-h-tap items-center gap-2 font-bold">
					<img src="/icons/icon-192.png" alt="" width={32} height={32} className="rounded-s" />
					なに食べよ <span className="font-normal text-ink-3">店舗管理画面</span>
				</Link>
			</header>
			<main
				id="main"
				className="mx-auto flex w-full max-w-[400px] flex-1 flex-col gap-6 px-gutter pt-[min(8dvh,64px)] pb-16">
				<div className="flex flex-col gap-1.5">
					<h1 className="text-figure leading-title font-bold">{title}</h1>
					{lead && <p className="text-body text-ink-2">{lead}</p>}
				</div>
				{children}
			</main>
		</div>
	);
}
