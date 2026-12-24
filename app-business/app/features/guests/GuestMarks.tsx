import type { GuestCard } from "@shared/contracts/guests";
import { useT } from "../../lib/i18n";
import { Badge, type BadgeTone } from "../../ui";
import { autoTagMessages, filterMessages } from "./messages";

const TONE: Partial<Record<GuestCard["autoTags"][number], BadgeTone>> = { no_show: "warn", regular: "ok" };

/** 名前の隣に出すバッジ。受付停止 → VIP → 自動のタグ → 店が付けたタグ の順 */
export function GuestMarks({ guest, limit = 4 }: { guest: GuestCard; limit?: number }) {
	const auto = useT(autoTagMessages);
	const filter = useT(filterMessages);
	const marks = [
		...(guest.isBlocked ? [{ key: "blocked", tone: "danger" as const, label: filter("blocked") }] : []),
		...(guest.isVip ? [{ key: "vip", tone: "brand" as const, label: filter("vip") }] : []),
		...guest.autoTags.map((tag) => ({ key: tag as string, tone: TONE[tag] ?? ("neutral" as const), label: auto(tag) })),
		...guest.tags.map((tag) => ({ key: `tag:${tag}`, tone: "neutral" as const, label: tag })),
	];
	if (marks.length === 0) return null;
	return (
		<span className="flex flex-wrap gap-1.5">
			{marks.slice(0, limit).map((mark) => (
				<Badge key={mark.key} tone={mark.tone}>
					{mark.label}
				</Badge>
			))}
			{marks.length > limit && <Badge>+{marks.length - limit}</Badge>}
		</span>
	);
}
