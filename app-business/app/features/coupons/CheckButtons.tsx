import { useT } from "../../lib/i18n";
import { useStore } from "../../lib/store";
import { Button, Notice, showToast } from "../../ui";
import { couponMessages } from "./messages";
import { useCouponWrite } from "./useCoupons";

/** 会計額が分からない来店で、クーポンを使ったかどうかを店舗が決める */
export function CheckButtons({ useId, minSpend }: { useId: string; minSpend: string }) {
	const t = useT(couponMessages);
	const { canPress } = useStore();
	const { send, isBusy } = useCouponWrite();
	const decide = async (isUsed: boolean) => {
		if (!(await send("POST", `/coupon-uses/${useId}/check`, { isUsed }))) return;
		showToast({
			message: t(isUsed ? "markedUsed" : "markedNotUsed"),
			action: { label: t("undo"), onPress: () => void decide(!isUsed) },
		});
	};
	return (
		<Notice tone="warn" title={t("checkTitle")}>
			<p>{t("checkBody", { minSpend })}</p>
			{canPress("reservation:write") && (
				<span className="flex flex-wrap gap-2 pt-2">
					<Button isBusy={isBusy} onClick={() => void decide(true)}>
						{t("markUsed")}
					</Button>
					<Button isBusy={isBusy} onClick={() => void decide(false)}>
						{t("markNotUsed")}
					</Button>
				</span>
			)}
		</Notice>
	);
}
