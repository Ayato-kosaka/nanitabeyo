import { Fragment, useState } from "react";
import { Ellipsis, Plus } from "lucide-react";
import { Link } from "react-router";
import { cx } from "../lib/cx";
import { useT } from "../lib/i18n";
import { useStore } from "../lib/store";
import { navMessages } from "../nav/messages";
import { screenPath, visibleSections, type Section } from "../nav/screens";
import { ListRow, Sheet } from "../ui";

export type NavCounts = Partial<Record<Section["key"], number>>;

const Count = ({ value }: { value: number | undefined }) =>
	value ? (
		<span className="absolute top-0.5 right-1 flex h-4 min-w-4 items-center justify-center rounded-full bg-danger px-1 text-badge leading-none font-bold text-on-danger">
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

/** 左の移動。64px で動かず、開閉しない（開け閉めのたびに台帳の位置が動くと、押し間違える） */
export function Rail({ activeSection, counts }: { activeSection: Section["key"] | null; counts: NavCounts }) {
	const t = useT(navMessages);
	const items = useNavItems();
	return (
		<nav
			aria-label={t("mainNav")}
			className="no-print flex w-rail shrink-0 flex-col items-center gap-0.5 overflow-y-auto border-r border-line bg-surface py-1.5 max-md:hidden">
			{items.map(({ section, to }, index) => {
				const isActive = section.key === activeSection;
				const Icon = section.icon;
				return (
					<Fragment key={section.key}>
						{index > 0 && items[index - 1]!.section.group !== section.group && (
							<span aria-hidden className="my-1 h-px w-8 shrink-0 bg-line" />
						)}
						<Link
							to={to}
							aria-current={isActive ? "page" : undefined}
							className={cx(
								"relative flex h-[52px] w-14 shrink-0 flex-col items-center justify-center gap-0.5 rounded-m text-badge",
								isActive ? "bg-surface-2 font-bold text-ink" : "text-ink-3 hover-fine:bg-surface-2",
							)}>
							<Icon aria-hidden className="size-[22px]" strokeWidth={isActive ? 2.25 : 1.75} />
							{t(section.label)}
							<Count value={counts[section.key]} />
						</Link>
					</Fragment>
				);
			})}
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
		const Icon = section.icon;
		return (
			<Link
				key={section.key}
				to={to}
				aria-current={isActive ? "page" : undefined}
				className={cx(cell, isActive ? "font-bold text-ink" : "text-ink-3")}>
				<span className="relative px-3">
					<Icon aria-hidden className="size-[22px]" strokeWidth={isActive ? 2.25 : 1.75} />
					<Count value={counts[section.key]} />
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
					<Ellipsis aria-hidden className="size-[22px]" />
					{t("more")}
				</button>
			)}
			<Sheet isOpen={isMoreOpen} onClose={() => setIsMoreOpen(false)} title={t("more")}>
				<ul className="-mx-4 -mt-4 divide-y divide-line" onClick={() => setIsMoreOpen(false)}>
					{rest.map(({ section, to }) => {
						const Icon = section.icon;
						return (
							<ListRow
								key={section.key}
								to={to}
								leading={<Icon aria-hidden className="size-5 text-ink-3" strokeWidth={1.75} />}
								title={t(section.label)}
							/>
						);
					})}
				</ul>
			</Sheet>
		</nav>
	);
}
