import { ChevronsLeft, ChevronsRight, Plus, X } from "lucide-react";
import { Dialog } from "radix-ui";
import { useState } from "react";
import { Link, useLocation } from "react-router";
import { cx } from "../lib/cx";
import { useT } from "../lib/i18n";
import { useStore } from "../lib/store";
import { navMessages } from "../nav/messages";
import { NavIcon } from "../nav/NavIcon";
import { screenPath, visibleSections, type Section } from "../nav/screens";
import { ListRow, Sheet } from "../ui";

export type NavCounts = Partial<Record<Section["key"], number>>;
export type NavItem = { section: Section; to: string };

const cut = (value: number) => (value > 99 ? "99+" : value);

/** どの画面から開いたかを問い合わせに添える。店舗や予約の ID は送らない */
const useHelpLink = () => {
	const { pathname } = useLocation();
	return { to: "/app/help", state: { from: pathname.replace(/[0-9a-f-]{36}/gi, ":id") } };
};

type RailProps = {
	items: readonly NavItem[];
	activeSection: Section["key"] | null;
	counts?: NavCounts;
	/** 名称を横に並べた 224px で表示する。1280px 以上の画面だけ */
	isOpen: boolean;
	onToggle: () => void;
	/** デモには問い合わせの画面が無い */
	hasHelp?: boolean;
};

/**
 * #2242 左の移動。1280px 以上は 224px と 64px を切り替える。
 * それより狭い画面では 64px に固定し、開くと 224px を本文に重ねる（本文の幅を変えると、台帳や表が並べ替わるため）。
 */
export function Rail({ items, activeSection, counts = {}, isOpen, onToggle, hasHelp = true }: RailProps) {
	const t = useT(navMessages);
	const [isOverlaid, setIsOverlaid] = useState(false);
	const close = () => setIsOverlaid(false);
	const list = { items, activeSection, counts, hasHelp };
	return (
		<>
			<nav
				aria-label={t("mainNav")}
				className="no-print flex w-rail shrink-0 flex-col bg-nav text-nav-ink max-md:hidden">
				<NavList {...list} isWide={isOpen} />
				<FoldButton isOpen={isOpen} onClick={onToggle} className="max-xl:hidden" />
				<FoldButton isOpen={false} onClick={() => setIsOverlaid(true)} className="xl:hidden" />
			</nav>
			<Dialog.Root open={isOverlaid} onOpenChange={setIsOverlaid}>
				<Dialog.Portal>
					<Dialog.Overlay className="fixed inset-0 z-40 animate-fade-in bg-scrim xl:hidden" />
					<Dialog.Content
						aria-describedby={undefined}
						className="fixed inset-y-0 left-0 z-40 flex w-rail-open flex-col bg-nav text-nav-ink shadow-e2 outline-none xl:hidden">
						<div className="flex h-bar shrink-0 items-center justify-between bg-surface pr-1">
							<Brand isWide />
							<Dialog.Title className="sr-only">{t("mainNav")}</Dialog.Title>
							<Dialog.Close
								aria-label={t("foldNav")}
								className="flex size-tap items-center justify-center rounded-m text-ink-2 hover-fine:bg-surface-2">
								<X aria-hidden className="size-5" />
							</Dialog.Close>
						</div>
						<nav aria-label={t("mainNav")} className="flex min-h-0 flex-1 flex-col pb-3" onClick={close}>
							<NavList {...list} isWide />
						</nav>
					</Dialog.Content>
				</Dialog.Portal>
			</Dialog.Root>
		</>
	);
}

/** サービス名。左の移動と同じ幅に置き、下の移動の列と端をそろえる */
export function Brand({ isWide, className }: { isWide: boolean; className?: string }) {
	const t = useT(navMessages);
	return (
		<span className={cx("flex min-w-0 items-center gap-2", isWide ? "px-4" : "justify-center", className)}>
			<img src="/icons/icon-192.png" alt="なに食べよ" width={28} height={28} className="shrink-0 rounded-s" />
			{isWide && (
				<>
					<span aria-hidden className="mx-1 h-6 w-px shrink-0 bg-line" />
					<span className="text-note font-bold whitespace-nowrap text-ink-strong">{t("service")}</span>
				</>
			)}
		</span>
	);
}

function NavList({
	items,
	activeSection,
	counts,
	isWide,
	hasHelp,
}: Required<Pick<RailProps, "items" | "activeSection" | "counts" | "hasHelp">> & { isWide: boolean }) {
	const t = useT(navMessages);
	const help = useHelpLink();
	const { pathname } = useLocation();
	const groups = items.reduce<NavItem[][]>((all, item) => {
		const last = all.at(-1);
		if (last?.[0]?.section.group === item.section.group) last.push(item);
		else all.push([item]);
		return all;
	}, []);
	return (
		<>
			<div className={cx("flex min-h-0 flex-1 flex-col overflow-x-hidden overflow-y-auto", isWide ? "pt-7" : "py-2")}>
				{groups.map((group) => {
					const { group: name } = group[0]!.section;
					return (
						<div
							key={name}
							role="group"
							aria-label={t(`group_${name}`)}
							className={cx(
								"flex flex-col gap-0.5",
								isWide ? "pb-7" : "not-first:mt-2 not-first:border-t not-first:border-nav-line not-first:pt-2",
							)}>
							{isWide && (
								<span aria-hidden className="px-3.5 pb-1.5 text-badge font-semibold tracking-[0.9px] text-nav-head">
									{t(`group_${name}`)}
								</span>
							)}
							{group.map(({ section, to }) => (
								<NavLinkItem
									key={section.key}
									to={to}
									icon={section.key}
									label={t(section.label)}
									count={counts[section.key]}
									isActive={section.key === activeSection}
									isWide={isWide}
								/>
							))}
						</div>
					);
				})}
			</div>
			{hasHelp && (
				<div className={cx("shrink-0 border-t border-nav-line", isWide ? "pt-2" : "pt-1")}>
					<NavLinkItem
						{...help}
						icon="help"
						label={t(isWide ? "contact" : "help")}
						isActive={pathname === help.to}
						isWide={isWide}
					/>
				</div>
			)}
		</>
	);
}

function NavLinkItem({
	to,
	state,
	icon,
	label,
	count,
	isActive,
	isWide,
}: {
	to: string;
	state?: unknown;
	icon: Section["key"] | "help";
	label: string;
	count?: number;
	isActive: boolean;
	isWide: boolean;
}) {
	return (
		<Link
			to={to}
			state={state}
			aria-current={isActive ? "page" : undefined}
			className={cx(
				"relative flex shrink-0 whitespace-nowrap focus-visible:-outline-offset-2 focus-visible:outline-nav-ink-on",
				isWide
					? "min-h-[36px] items-center gap-2.5 pr-3.5 pl-[18px] text-data pointer-coarse:min-h-tap"
					: "h-[52px] flex-col items-center justify-center gap-1 text-badge",
				isActive
					? "bg-nav-on font-bold text-nav-ink-on before:absolute before:top-1/2 before:left-0 before:h-6 before:w-[3px] before:-translate-y-1/2 before:rounded-r-[3px] before:bg-nav-mark"
					: "hover-fine:bg-nav-hover",
			)}>
			<NavIcon of={icon} className={isWide ? "size-4" : "size-5"} />
			{label}
			{!!count && (
				<span
					className={cx(
						"flex h-[18px] min-w-[18px] items-center justify-center rounded-full bg-alert px-1 text-badge leading-none font-bold text-on-danger",
						isWide ? "ml-auto" : "absolute top-1 left-1/2 ml-1",
					)}>
					{cut(count)}
				</span>
			)}
		</Link>
	);
}

function FoldButton({ isOpen, onClick, className }: { isOpen: boolean; onClick: () => void; className: string }) {
	const t = useT(navMessages);
	const Icon = isOpen ? ChevronsLeft : ChevronsRight;
	return (
		<button
			type="button"
			aria-expanded={isOpen}
			aria-label={t(isOpen ? "foldNav" : "unfoldNav")}
			onClick={onClick}
			className={cx(
				"flex shrink-0 items-center gap-2.5 text-sub whitespace-nowrap text-nav-head hover-fine:bg-nav-hover focus-visible:-outline-offset-2 focus-visible:outline-nav-ink-on",
				isOpen ? "mb-2 min-h-[36px] pl-[18px]" : "h-11 justify-center",
				className,
			)}>
			<Icon aria-hidden absoluteStrokeWidth strokeWidth={1.5} className={isOpen ? "size-4" : "size-5"} />
			{isOpen && t("foldNav")}
		</button>
	);
}

/** スマートフォンの下の移動。中央に «予約登録» を置く（電話を受けた時点で、どの画面からも 1 回で開始できる） */
export function PhoneNav({
	items,
	activeSection,
	counts = {},
	addTo,
}: {
	items: readonly NavItem[];
	activeSection: Section["key"] | null;
	counts?: NavCounts;
	/** 予約を登録する画面。登録の権限が無い人には渡さない */
	addTo?: string;
}) {
	const t = useT(navMessages);
	const help = useHelpLink();
	const [isMoreOpen, setIsMoreOpen] = useState(false);
	const bar = items.filter((item) => item.section.isOnPhoneBar);
	const rest = items.filter((item) => !item.section.isOnPhoneBar);
	const cell = "relative flex h-nav min-w-0 flex-1 flex-col items-center justify-center gap-0.5 text-badge";
	const tab = ({ section, to }: NavItem) => {
		const isActive = section.key === activeSection;
		const count = counts[section.key];
		return (
			<Link
				key={section.key}
				to={to}
				aria-current={isActive ? "page" : undefined}
				className={cx(cell, isActive ? "font-bold text-link" : "text-ink-3")}>
				<NavIcon of={section.key} />
				{t(section.label)}
				{!!count && (
					<span className="absolute top-1 left-1/2 ml-1.5 flex h-4 min-w-4 items-center justify-center rounded-full bg-alert px-1 text-badge leading-none font-bold text-on-danger">
						{cut(count)}
					</span>
				)}
			</Link>
		);
	};
	return (
		<nav
			aria-label={t("mainNav")}
			className="no-print fixed inset-x-0 bottom-0 z-20 flex border-t border-line bg-surface pb-[env(safe-area-inset-bottom)] md:hidden">
			{bar.slice(0, 2).map(tab)}
			{addTo && (
				<Link to={addTo} className={cx(cell, "font-bold text-ink-strong")}>
					{/* 地の高さ 28px のうち 8px は上下にはみ出させ、文字の位置をほかの項目とそろえる */}
					<span className="-my-1 flex h-7 w-10 items-center justify-center rounded-m bg-cta text-on-cta">
						<Plus aria-hidden className="size-5" strokeWidth={2.5} />
					</span>
					{t("addReservation")}
				</Link>
			)}
			{bar.slice(2).map(tab)}
			<button
				type="button"
				aria-haspopup="dialog"
				onClick={() => setIsMoreOpen(true)}
				className={cx(
					cell,
					rest.some((item) => item.section.key === activeSection) ? "font-bold text-link" : "text-ink-3",
				)}>
				<NavIcon of="more" />
				{t("more")}
			</button>
			<Sheet isOpen={isMoreOpen} onClose={() => setIsMoreOpen(false)} title={t("more")}>
				<ul className="-mx-4 -mt-4 divide-y divide-line-row" onClick={() => setIsMoreOpen(false)}>
					{rest.map(({ section, to }) => (
						<ListRow
							key={section.key}
							to={to}
							leading={<NavIcon of={section.key} className="size-5 text-ink-3" />}
							title={t(section.label)}
						/>
					))}
					<ListRow
						to={help.to}
						state={help.state}
						leading={<NavIcon of="help" className="size-5 text-ink-3" />}
						title={t("contact")}
					/>
				</ul>
			</Sheet>
		</nav>
	);
}

/** 店舗の画面で使う項目 */
export function useNavItems(): NavItem[] {
	const { store, can, isSharedDevice, isDemo } = useStore();
	const access = { can, isSharedDevice, isDemo, features: store.features };
	return visibleSections(access).map(({ section, screen }) => ({ section, to: screenPath(screen, store.id) }));
}
