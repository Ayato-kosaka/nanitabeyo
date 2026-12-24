import type { CouponView } from "@shared/contracts/coupons";
import { MoreHorizontal } from "lucide-react";
import { useState } from "react";
import { useSearchParams } from "react-router";
import { useT } from "../../lib/i18n";
import {
	Badge,
	Button,
	EmptyState,
	ErrorState,
	IconButton,
	LinkButton,
	Menu,
	Notice,
	Page,
	showToast,
	SkeletonRows,
	Tabs,
	type BadgeTone,
	type MenuItem,
} from "../../ui";
import { useStoreLink } from "../analytics/format";
import { CouponSheet } from "./CouponSheet";
import { CouponUsesList } from "./CouponUsesList";
import { copyOf, draftOf, newDraft, type CouponDraft } from "./draft";
import { couponMessages } from "./messages";
import { useCouponText } from "./text";
import { useCoupons, useCouponUses, useCouponWrite } from "./useCoupons";

const TONES: Record<CouponView["state"], BadgeTone> = {
	active: "ok",
	scheduled: "neutral",
	stopped: "warn",
	ended: "neutral",
};
type Opened = { coupon: CouponView | null; draft: CouponDraft };

export function CouponsView() {
	const t = useT(couponMessages);
	const link = useStoreLink();
	const [params, setParams] = useSearchParams();
	const tab = params.get("tab") === "uses" ? "uses" : "list";
	const { data: list, error, refetch } = useCoupons();
	const uses = useCouponUses(null);
	const write = useCouponWrite();
	const [opened, setOpened] = useState<Opened | null>(null);
	const createButton = list && (
		<Button variant="primary" onClick={() => setOpened({ coupon: null, draft: newDraft(list.today) })}>
			{t("create")}
		</Button>
	);
	const verify = link("verify");
	const reception = link("settings/reception");
	return (
		<Page title={t("title")} lead={t("lead")} actions={list && list.coupons.length > 0 && createButton}>
			{error && !list ? (
				<ErrorState error={error} onRetry={() => void refetch()} />
			) : !list ? (
				<SkeletonRows />
			) : list.coupons.length === 0 ? (
				<EmptyState title={t("emptyTitle")} body={t("emptyBody")} action={createButton} />
			) : (
				<div className="flex max-w-[860px] flex-col gap-4">
					{!list.isShownToGuests ? (
						<Notice
							tone="warn"
							title={t("notShownTitle")}
							action={verify && <LinkButton to={verify}>{t("toVerify")}</LinkButton>}>
							<p>{t("notShownBody")}</p>
						</Notice>
					) : (
						!list.isWebOpen && (
							<Notice
								tone="warn"
								title={t("webClosedTitle")}
								action={reception && <LinkButton to={reception}>{t("toReception")}</LinkButton>}>
								<p>{t("webClosedBody")}</p>
							</Notice>
						)
					)}
					<Tabs
						label={t("tabs")}
						items={[
							{ value: "list", label: t("tabList") },
							{ value: "uses", label: t("tabUses"), count: uses.data?.pages[0]?.checkCount || undefined },
						]}
						value={tab}
						onChange={(next) => setParams(next === "uses" ? { tab: next } : {}, { replace: true })}>
						{tab === "uses" ? (
							<CouponUsesList />
						) : (
							<ul className="divide-y divide-line border-y border-line">
								{list.coupons.map((coupon) => (
									<CouponRow
										key={coupon.id}
										coupon={coupon}
										write={write}
										onEdit={() => setOpened({ coupon, draft: draftOf(coupon) })}
										onCopy={() => setOpened({ coupon: null, draft: copyOf(coupon, list.today) })}
									/>
								))}
							</ul>
						)}
					</Tabs>
				</div>
			)}
			{list && opened && (
				<CouponSheet
					coupon={opened.coupon}
					initial={opened.draft}
					currency={list.currency}
					today={list.today}
					write={write}
					onClose={() => setOpened(null)}
				/>
			)}
		</Page>
	);
}

function CouponRow({
	coupon,
	write,
	onEdit,
	onCopy,
}: {
	coupon: CouponView;
	write: ReturnType<typeof useCouponWrite>;
	onEdit: () => void;
	onCopy: () => void;
}) {
	const t = useT(couponMessages);
	const text = useCouponText();
	const { id, title, state } = coupon;
	const setActive = async (isActive: boolean) => {
		if (!(await write.send("PUT", `/coupons/${id}/active`, { isActive }))) return;
		showToast({
			message: t(isActive ? "resumedToast" : "stoppedToast", { title }),
			action: { label: t("undo"), onPress: () => void setActive(!isActive) },
		});
	};
	const operations: (MenuItem | false)[] = [
		{ key: "edit", label: t("edit"), onSelect: onEdit },
		{ key: "copy", label: t("copy"), onSelect: onCopy },
		(state === "active" || state === "scheduled") && {
			key: "stop",
			label: t("stop"),
			description: t("stopBody"),
			onSelect: () => void setActive(false),
		},
		state === "stopped" && { key: "resume", label: t("resume"), onSelect: () => void setActive(true) },
	];
	return (
		<li className="relative flex items-start gap-3 py-3 hover-fine:bg-surface-2">
			<div className="flex min-w-0 flex-1 flex-col gap-0.5">
				<span className="flex flex-wrap items-center gap-2">
					<button
						type="button"
						onClick={onEdit}
						className="text-left text-section font-bold break-words after:absolute after:inset-0 after:content-['']">
						{title}
					</button>
					<Badge tone={TONES[state]}>{t(state)}</Badge>
				</span>
				<span className="text-body">{text.benefit(coupon)}</span>
				<span className="text-note text-ink-3">{[...text.conditions(coupon), text.period(coupon)].join(" ／ ")}</span>
				<span className="text-note font-semibold text-ink-2">
					{t("counts", { reserved: coupon.reservedCount, used: coupon.usedCount })}
				</span>
			</div>
			<div className="relative z-1">
				<Menu
					label={t("more", { title })}
					align="end"
					trigger={
						<IconButton label={t("more", { title })}>
							<MoreHorizontal aria-hidden className="size-5" />
						</IconButton>
					}
					groups={[{ items: operations.filter((item): item is MenuItem => item !== false) }]}
				/>
			</div>
		</li>
	);
}
