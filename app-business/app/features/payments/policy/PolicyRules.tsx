import type { PolicyList, ReservationPolicy } from "@shared/contracts/payments";
import { ChevronDown, ChevronUp } from "lucide-react";
import { useState } from "react";
import { storePath } from "../../../lib/api";
import { useT } from "../../../lib/i18n";
import { useStore } from "../../../lib/store";
import { Badge, Button, EmptyState, IconButton, LinkButton, Notice, showToast } from "../../../ui";
import { usePaymentsSend } from "../api";
import { draftOf, templateOf, type PolicyDraft } from "./draft";
import { policyMessages } from "./messages";
import { PolicySheet } from "./PolicySheet";
import { usePolicyWords } from "./usePolicyWords";

type Opened = { draft: PolicyDraft; saved: ReservationPolicy | null };

/** 決まりの一覧。上から順に見るので、並びそのものが中身になる */
export function PolicyRules({ list }: { list: PolicyList }) {
	const t = useT(policyMessages);
	const { store, can } = useStore();
	const { send, isBusy } = usePaymentsSend();
	const words = usePolicyWords(list);
	const [opened, setOpened] = useState<Opened | null>(null);
	const { items, account, isMock } = list;
	const start = (target: "course" | "seat") =>
		setOpened({ draft: templateOf(target, t(target === "course" ? "nameCourse" : "nameSeat")), saved: null });

	const move = async (index: number, by: -1 | 1) => {
		const keys = items.map((item) => item.policyKey);
		[keys[index], keys[index + by]] = [keys[index + by]!, keys[index]!];
		const result = await send("PUT", storePath(store.id, "/payment-policies/order"), { policyKeys: keys });
		if (result.ok) showToast({ message: t("orderSaved") });
		else if (result.error) showToast({ message: result.error, tone: "failed" });
	};
	return (
		<div className="flex max-w-[760px] flex-col gap-5">
			{!account.canCharge && (
				<Notice
					tone="warn"
					title={t("accountTitle")}
					action={can("payout:read") && <LinkButton to="/app/org/payouts">{t("accountOpen")}</LinkButton>}>
					<p>{t("accountBody")}</p>
					{!can("payout:read") && <p>{t("accountAsk")}</p>}
				</Notice>
			)}
			{isMock && <p className="text-note text-ink-3">{t("mockNote")}</p>}
			{items.length === 0 ? (
				<EmptyState
					title={t("emptyTitle")}
					body={t("emptyBody")}
					action={
						<div className="flex flex-wrap justify-center gap-2">
							<Button onClick={() => start("course")}>{t("fromCourse")}</Button>
							<Button onClick={() => start("seat")}>{t("fromSeat")}</Button>
						</div>
					}
				/>
			) : (
				<>
					<p className="text-body text-ink-2">{t("orderHint")}</p>
					<ol aria-label={t("tabRules")} className="divide-y divide-line border-y border-line">
						{items.map((policy, index) => (
							<li key={policy.policyKey} className="relative flex items-center gap-3 py-3 hover-fine:bg-surface-2">
								<span aria-hidden className="w-6 shrink-0 text-center text-section font-bold text-ink-3">
									{index + 1}
								</span>
								<div className="flex min-w-0 flex-1 flex-col gap-0.5">
									<div className="flex flex-wrap items-center gap-x-2 gap-y-1">
										<button
											type="button"
											onClick={() => setOpened({ draft: draftOf(policy), saved: policy })}
											className="text-left text-body font-bold break-words after:absolute after:inset-0 after:content-['']">
											{policy.name}
										</button>
										<Badge>{t(`kind_${policy.kind}`)}</Badge>
									</div>
									{words.conditionsOf(policy) !== policy.name && (
										<p className="text-note text-ink-2">{words.conditionsOf(policy)}</p>
									)}
									<p className="text-note text-ink-3">{words.ratesOf(policy)}</p>
								</div>
								{items.length > 1 && (
									// 行全体を押せる面の上に置く
									<div className="relative z-1 flex shrink-0">
										<IconButton
											label={t("moveUp", { name: policy.name })}
											disabled={index === 0 || isBusy}
											onClick={() => void move(index, -1)}>
											<ChevronUp aria-hidden className="size-5" />
										</IconButton>
										<IconButton
											label={t("moveDown", { name: policy.name })}
											disabled={index === items.length - 1 || isBusy}
											onClick={() => void move(index, 1)}>
											<ChevronDown aria-hidden className="size-5" />
										</IconButton>
									</div>
								)}
							</li>
						))}
					</ol>
					<Button className="self-start" onClick={() => start("course")}>
						{t("add")}
					</Button>
				</>
			)}
			{opened && (
				<PolicySheet
					// 別の決まりを開いたら、打ちかけを持ち越さない
					key={opened.saved?.id ?? "new"}
					initial={opened.draft}
					saved={opened.saved}
					list={list}
					onClose={() => setOpened(null)}
				/>
			)}
		</div>
	);
}
