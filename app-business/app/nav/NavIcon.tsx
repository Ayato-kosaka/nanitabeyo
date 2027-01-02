import {
	Building2,
	CalendarDays,
	ChartColumn,
	CircleHelp,
	Ellipsis,
	House,
	Inbox,
	Megaphone,
	Settings,
	Store,
	UsersRound,
	UtensilsCrossed,
	type LucideIcon,
} from "lucide-react";
import { cx } from "../lib/cx";
import type { SectionKey } from "./screens";

/** #2242 移動のアイコン。線の太さは大きさに関わらず 1.5px。選択中かどうかは地と文字の色だけで示し、形は変えない */
const ICONS: Record<SectionKey | "more" | "help", LucideIcon> = {
	home: House,
	ledger: CalendarDays,
	inbox: Inbox,
	guests: UsersRound,
	shop: Store,
	menus: UtensilsCrossed,
	insights: ChartColumn,
	promotion: Megaphone,
	settings: Settings,
	org: Building2,
	help: CircleHelp,
	more: Ellipsis,
};

export function NavIcon({ of, className = "size-5" }: { of: keyof typeof ICONS; className?: string }) {
	const Icon = ICONS[of];
	return <Icon aria-hidden absoluteStrokeWidth strokeWidth={1.5} className={cx("shrink-0", className)} />;
}
