import type { GuestCard, GuestDuplicateGroup, GuestDuplicates } from "@shared/contracts/guests";
import { useState } from "react";
import { Link } from "react-router";
import { useT } from "../../lib/i18n";
import { useStore } from "../../lib/store";
import { Badge, Button, Checkbox, ConfirmDialog, EmptyState, ErrorState, showToast, SkeletonRows } from "../../ui";
import { useDateText } from "./format";
import { duplicateMessages, guestMessages } from "./messages";
import { useRead, useSend } from "./request";

/**
 * 同じ方の可能性がある顧客の組。確かな組は全員を選んだ状態で出し、名前だけの一致や
 * 家族の番号の組は 1 人ずつ選んでもらう（別の人の好みとアレルギーを混ぜないため）。
 */
export function DuplicateGroups() {
	const t = useT(duplicateMessages);
	const query = useRead<GuestDuplicates>("guests", "/guests/duplicates");
	if (query.isPending) return <SkeletonRows />;
	if (!query.data) return <ErrorState error={query.error} onRetry={() => void query.refetch()} />;
	const { items, total } = query.data;
	if (items.length === 0) return <EmptyState title={t("empty")} body={t("emptyBody")} />;
	return (
		<div className="flex flex-col gap-3">
			<p className="text-body text-ink-2">{t("lead")}</p>
			<p aria-live="polite" className="text-body text-ink-3">
				{t("total", { n: total })}
			</p>
			<ul className="flex flex-col gap-3">
				{items.map((group) => (
					<li key={group.guests.map(({ id }) => id).join()}>
						<Group group={group} />
					</li>
				))}
			</ul>
			{total > items.length && <p className="text-note text-ink-3">{t("rest", { n: total - items.length })}</p>}
		</div>
	);
}

function Group({ group }: { group: GuestDuplicateGroup }) {
	const t = useT(duplicateMessages);
	const name = useT(guestMessages);
	const { store, canPress } = useStore();
	const { ofMs } = useDateText();
	const { send, isBusy } = useSend("guests");
	const isLikely = group.certainty === "likely";
	const [picked, setPicked] = useState<readonly string[]>(isLikely ? group.guests.map(({ id }) => id) : []);
	const [isConfirming, setIsConfirming] = useState(false);
	const canMerge = canPress("guest:merge");
	const chosen = group.guests.filter(({ id }) => picked.includes(id));
	const [main, ...others] = chosen;
	const merge = async () => {
		let count = 0;
		for (const other of others) {
			const sent = await send("POST", `/guests/${main!.id}/merge`, { otherGuestId: other.id });
			if (!sent.ok) break;
			count += 1;
		}
		if (count > 0) showToast({ message: t("merged", { n: count + 1, name: main!.name }) });
		setIsConfirming(false);
	};
	const facts = (guest: GuestCard) =>
		[
			guest.phoneLast4 ? name("phoneLast4", { digits: guest.phoneLast4 }) : t("noPhone"),
			`${name("visits")} ${name("visitCount", { n: guest.visitCount })}`,
			guest.lastVisitMs !== null && `${name("lastVisit")} ${ofMs(guest.lastVisitMs, true)}`,
			guest.company,
		]
			.filter(Boolean)
			.join(" / ");
	const row = (guest: GuestCard) => (
		<span className="flex flex-col [overflow-wrap:anywhere]">
			<span className="font-semibold">
				{name("suffix", { name: guest.name })}
				{guest.nameKana && <span className="ml-2 text-note font-normal text-ink-3">{guest.nameKana}</span>}
			</span>
			<span className="text-note font-normal text-ink-3">{facts(guest)}</span>
			{guest.allergies.length > 0 && (
				<span className="text-note font-bold text-allergy">
					{name("allergy")}: {guest.allergies.join("・")}
				</span>
			)}
		</span>
	);
	return (
		<section
			aria-label={t(group.reason)}
			className="rounded-l border border-line bg-surface px-[18px] py-3 max-md:px-4">
			<div className="flex flex-wrap items-center gap-x-3 gap-y-1 pb-1">
				<Badge tone={isLikely ? "warn" : "neutral"}>{t(group.certainty)}</Badge>
				<h2 className="text-body font-bold">{t(isLikely ? group.reason : `${group.reason}Only`)}</h2>
			</div>
			<ul className="divide-y divide-line">
				{group.guests.map((guest) => (
					<li key={guest.id} className="flex items-center justify-between gap-3 py-1">
						{canMerge ? (
							<Checkbox
								label={row(guest)}
								checked={picked.includes(guest.id)}
								onChange={(isOn) => setPicked(isOn ? [...picked, guest.id] : picked.filter((id) => id !== guest.id))}
							/>
						) : (
							<div className="py-2 text-body">{row(guest)}</div>
						)}
						<Link
							to={`/app/${store.id}/guests/${guest.id}`}
							aria-label={t("openOf", { name: guest.name })}
							className="flex min-h-tap shrink-0 items-center px-2 text-body font-medium text-link hover-fine:underline hover-fine:underline-offset-4">
							{t("open")}
						</Link>
					</li>
				))}
			</ul>
			{canMerge && (
				<div className="flex flex-wrap items-center justify-end gap-x-4 gap-y-2 pt-2">
					<Button disabledReason={chosen.length < 2 ? t("pickTwo") : null} onClick={() => setIsConfirming(true)}>
						{t("merge")}
					</Button>
				</div>
			)}
			{isConfirming && main && (
				<ConfirmDialog
					isOpen
					onClose={() => setIsConfirming(false)}
					onConfirm={() => void merge()}
					isBusy={isBusy}
					isDanger={false}
					title={t("confirmTitle", { n: chosen.length, name: main.name })}
					body={t("confirmBody", { name: main.name })}
					confirmLabel={name("merge")}
				/>
			)}
		</section>
	);
}
