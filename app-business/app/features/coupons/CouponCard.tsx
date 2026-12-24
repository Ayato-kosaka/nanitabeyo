import type { PublicCoupon } from "@shared/contracts/coupons";
import { TicketPercent } from "lucide-react";
import type { ReactNode } from "react";
import { cx } from "../../lib/cx";
import { useCouponText } from "./text";

/** 来店客に見せるクーポン 1 枚。予約の画面と、店舗が作るときの見本で同じものを使う */
export function CouponCard({
	coupon,
	aside,
	className,
}: {
	coupon: Omit<PublicCoupon, "id">;
	aside?: ReactNode;
	className?: string;
}) {
	const text = useCouponText();
	return (
		<div className={cx("flex items-start gap-3 text-body", className)}>
			<TicketPercent aria-hidden className="mt-0.5 size-5 shrink-0 text-brand" />
			<div className="flex min-w-0 flex-1 flex-col gap-0.5">
				<p className="font-bold break-words">{coupon.title}</p>
				<p>{text.benefit(coupon)}</p>
				<p className="text-note text-ink-3">{text.conditions(coupon).join(" ／ ")}</p>
				<p className="text-note text-ink-3">{text.period(coupon)}</p>
			</div>
			{aside}
		</div>
	);
}
