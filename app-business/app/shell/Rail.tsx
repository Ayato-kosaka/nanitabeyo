import { Fragment, useState } from "react";
import { Plus } from "lucide-react";
import { Link } from "react-router";
import { cx } from "../lib/cx";
import { useT } from "../lib/i18n";
import { useStore } from "../lib/store";
import { navMessages } from "../nav/messages";
import { NavIcon } from "../nav/NavIcon";
import { screenPath, visibleSections, type Section } from "../nav/screens";
import { ListRow, Sheet } from "../ui";

export type NavCounts = Partial<Record<Section["key"], number>>;

/** 未対応の件数。アイコンの右上に少しだけ重ね、何のアイコンかが隠れないようにする */
const Count = ({ value, className }: { value: number | undefined; className: string }) =>
	value ? (
		<span
			className={cx(
				"absolute left-1/2 ml-0.5 flex h-4 min-w-4 whitespace-nowrap items-center justify-center rounded-full bg-danger px-1 text-badge leading-none font-bold text-on-danger",
				className,
			)}>
			{value > 99 ? "99+" : value}
		</span>
	) : null;

function useNavItems() {
	const { store, can, isSharedDevice, isDemo } = useStore();
	return visibleSections({ can, isSharedDevice, isDemo, features: store.features }).map(({ section, screen }) => ({
		section,
		to: screenPath(screen, store.id),
	}));
}

/**
 * 左の移動。1280px 以上では、アイコンと名称を横に並べた 216px と、アイコンだけの 64px を切り替えられる。
 * それより狭い画面では 64px のまま（開くと、台帳や表の幅が足りなくなる）。
 */
export function Rail({
	activeSection,
	counts,
	isOpen,
	onToggle,
}: {
	activeSection: Section["key"] | null;
	counts: NavCounts;
	isOpen: boolean;
	onToggle: () => void;
}) {
	const t = useT(navMessages);
	const items = useNavItems();
	return (
		<nav
			aria-label={t("mainNav")}
			className={cx(
				"no-print flex w-rail shrink-0 flex-col gap-0.5 overflow-x-hidden overflow-y-auto border-r border-line bg-surface px-1 py-1.5 max-md:hidden",
				isOpen && "xl:px-3 xl:py-3",
			)}>
			{items.map(({ section, to }, index) => {
				const isActive = section.key === activeSection;
				const isFirst = items[index - 1]?.section.group !== section.group;
				return (
					<Fragment key={section.key}>
						{isFirst && index > 0 && (
							<span aria-hidden className={cx("mx-2.5 my-1 h-px shrink-0 bg-line", isOpen && "xl:hidden")} />
						)}
						{isFirst && isOpen && (
							<span className="hidden px-3 pt-4 pb-1.5 text-sub text-ink-3 first:pt-1 xl:block">
								{t(`group_${section.group}`)}
							</span>
						)}
						<Link
							to={to}
							aria-current={isActive ? "page" : undefined}
							className={cx(
								"relative flex h-[52px] shrink-0 flex-col items-center justify-center gap-[3px] rounded-m text-badge whitespace-nowrap focus-visible:-outline-offset-2",
								isOpen && "xl:h-11 xl:flex-row xl:justify-start xl:gap-3 xl:px-3 xl:text-data",
								isActive ? "bg-surface-2 font-bold text-ink" : "text-ink-3 hover-fine:bg-quiet",
								isOpen && !isActive && "xl:text-ink-2",
							)}>
							<NavIcon of={section.key} />
							{t(section.label)}
							<Count
								value={counts[section.key]}
								className={cx("top-0.5", isOpen && "xl:static xl:ml-auto xl:h-5 xl:min-w-5")}
							/>
						</Link>
					</Fragment>
				);
			})}
			<button
				type="button"
				aria-expanded={isOpen}
				aria-label={t(isOpen ? "foldNav" : "unfoldNav")}
				onClick={onToggle}
				className={cx(
					"mt-auto hidden h-11 shrink-0 items-center gap-3 rounded-m text-note whitespace-nowrap text-ink-3 hover-fine:bg-quiet focus-visible:-outline-offset-2 xl:flex",
					isOpen ? "px-3" : "justify-center",
				)}>
				<svg aria-hidden viewBox="0 0 24 24" className={cx("size-[22px] shrink-0", !isOpen && "rotate-180")}>
					<path
						d="M12 6 6 12l6 6M18 6l-6 6 6 6"
						fill="none"
						stroke="currentColor"
						strokeWidth="2"
						strokeLinecap="round"
						strokeLinejoin="round"
					/>
				</svg>
				{isOpen && t("foldNav")}
			</button>
		</nav>
	);
}

/** スマホの下の移動。真ん中に «予約を入れる» を置く（電話を受けた瞬間に、どの画面からでも押せる） */
export function PhoneNav({ activeSection, counts }: { activeSection: Section["key"] | null; counts: NavCounts }) {
	const t = useT(navMessages);
	const { store, can } = useStore();
	const items = useNavItems();
	const [isMoreOpen, setIsMoreOpen] = useState(false);
	const bar = items.filter((item) => item.section.isOnPhoneBar);
	const rest = items.filter((item) => !item.section.isOnPhoneBar);
	const cell = "relative flex h-nav flex-1 flex-col items-center justify-center gap-0.5 text-badge";
	const tab = ({ section, to }: (typeof items)[number]) => {
		const isActive = section.key === activeSection;
		return (
			<Link
				key={section.key}
				to={to}
				aria-current={isActive ? "page" : undefined}
				className={cx(cell, isActive ? "font-bold text-ink" : "text-ink-3")}>
				<span className="relative px-3">
					<NavIcon of={section.key} />
					<Count value={counts[section.key]} className="-top-1.5" />
				</span>
				{t(section.label)}
			</Link>
		);
	};
	return (
		<nav
			aria-label={t("mainNav")}
			className="no-print fixed inset-x-0 bottom-0 z-20 flex border-t border-line bg-surface pb-[env(safe-area-inset-bottom)] md:hidden">
			{bar.slice(0, 2).map(tab)}
			{can("reservation:write") && (
				<Link to={`/app/${store.id}/ledger?new=1`} className={cx(cell, "font-bold text-ink")}>
					<span className="flex h-7 w-10 items-center justify-center rounded-m bg-cta text-on-cta">
						<Plus aria-hidden className="size-5" strokeWidth={2.5} />
					</span>
					{t("newReservation")}
				</Link>
			)}
			{bar.slice(2).map(tab)}
			{rest.length > 0 && (
				<button
					type="button"
					aria-haspopup="dialog"
					onClick={() => setIsMoreOpen(true)}
					className={cx(
						cell,
						rest.some((item) => item.section.key === activeSection) ? "font-bold text-ink" : "text-ink-3",
					)}>
					<NavIcon of="more" />
					{t("more")}
				</button>
			)}
			<Sheet isOpen={isMoreOpen} onClose={() => setIsMoreOpen(false)} title={t("more")}>
				<ul className="-mx-4 -mt-4 divide-y divide-line" onClick={() => setIsMoreOpen(false)}>
					{rest.map(({ section, to }) => (
						<ListRow
							key={section.key}
							to={to}
							leading={<NavIcon of={section.key} className="text-ink-3" />}
							title={t(section.label)}
						/>
					))}
				</ul>
			</Sheet>
		</nav>
	);
}
