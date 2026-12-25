import type { GuestCard, GuestContact, GuestDetail } from "@shared/contracts/guests";
import { Ellipsis, Mail, Phone } from "lucide-react";
import { useEffect, useState, type ReactNode } from "react";
import { useNavigate } from "react-router";
import { useT } from "../../lib/i18n";
import { cx } from "../../lib/cx";
import { formatPhone } from "../../lib/phone";
import { isApiError } from "../../lib/api";
import { useStore } from "../../lib/store";
import {
	Button,
	EmptyState,
	ErrorState,
	Facts,
	IconButton,
	LinkButton,
	List,
	Menu,
	type MenuItem,
	Notice,
	Page,
	Section,
	showToast,
	SkeletonRows,
} from "../../ui";
import { BlockDialog, EraseDialog, MergeGuestDialog } from "./GuestDialogs";
import { useBirthdayText, useDateText, useMoney } from "./format";
import { GuestMarks } from "./GuestMarks";
import { EraseRequestDialog, EraseRequestNotice, MarketingDialog } from "./GuestRequests";
import { GuestSheet } from "./GuestSheet";
import { guestMessages } from "./messages";
import { useRead, useSend } from "./request";
import { VisitList } from "./VisitList";

/** お客様 1 人。電話を受けながら開くので、気をつけること → これまで → 来店の順に上から出す */
export function GuestView({ guestId }: { guestId: string }) {
	const t = useT(guestMessages);
	const { store, isDemo } = useStore();
	const navigate = useNavigate();
	const root = `/app/${store.id}/guests`;
	const query = useRead<GuestDetail>("guests", `/guests/${guestId}`);
	const guest = query.data;
	const movedTo = guest && guest.id !== guestId ? guest.id : null;
	useEffect(() => {
		if (!movedTo) return;
		showToast({ message: t("mergedInto") });
		void navigate(`${root}/${movedTo}`, { replace: true });
	}, [movedTo, navigate, root, t]);
	const backTo = { to: root, label: t("back") };
	if (guest && !movedTo) return <Loaded guest={guest} backTo={backTo} />;
	const isGone = isApiError(query.error) && query.error.kind === "not_found";
	return (
		<Page title={t("detail")} backTo={backTo} isDemo={isDemo}>
			{isGone ? (
				<EmptyState
					title={t("notFound")}
					body={t("notFoundBody")}
					action={<LinkButton to={root}>{t("toList")}</LinkButton>}
				/>
			) : query.isError ? (
				<ErrorState error={query.error} onRetry={() => void query.refetch()} />
			) : (
				<SkeletonRows />
			)}
		</Page>
	);
}

function Loaded({ guest, backTo }: { guest: GuestDetail; backTo: { to: string; label: string } }) {
	const t = useT(guestMessages);
	const { can, canPress, isDemo } = useStore();
	const { send, isBusy } = useSend("guests");
	const [open, setOpen] = useState<"edit" | "block" | "erase" | "request" | "marketing" | null>(null);
	const [merging, setMerging] = useState<GuestCard | null>(null);
	const close = () => setOpen(null);
	const canWrite = can("guest:write") && !guest.isAnonymized;
	const unblock = async () => {
		const sent = await send("PUT", `/guests/${guest.id}/block`, { isBlocked: false });
		if (sent.ok) showToast({ message: t("unblocked") });
	};
	const split = async (other: { id: string; name: string }) => {
		const sent = await send("POST", `/guests/${guest.id}/split`, { otherGuestId: other.id });
		if (sent.ok) showToast({ message: t("splitDone", { name: other.name }) });
	};
	const menu: MenuItem[] = guest.isAnonymized
		? []
		: [
				...(canPress("guest:block")
					? [
							guest.isBlocked
								? { key: "unblock", label: t("unblock"), onSelect: () => void unblock() }
								: { key: "block", label: t("block"), onSelect: () => setOpen("block") },
						]
					: []),
				...(canWrite && !guest.eraseRequest
					? [{ key: "request", label: t("requestErase"), onSelect: () => setOpen("request") }]
					: []),
				...(can("guest:erase")
					? [{ key: "erase", label: t("erase"), isDanger: true, onSelect: () => setOpen("erase") }]
					: []),
			];
	return (
		<Page
			title={guest.isAnonymized ? t("erasedName") : t("suffix", { name: guest.name })}
			lead={guest.isAnonymized ? t("erasedBody") : <GuestMarks guest={guest} limit={8} />}
			backTo={backTo}
			isDemo={isDemo}
			actions={
				<>
					{canWrite && <Button onClick={() => setOpen("edit")}>{t("edit")}</Button>}
					{menu.length > 0 && (
						<Menu
							label={t("others")}
							align="end"
							trigger={
								<IconButton label={t("others")} isBordered>
									<Ellipsis aria-hidden className="size-5" />
								</IconButton>
							}
							groups={[{ items: menu }]}
						/>
					)}
				</>
			}>
			<div className="flex flex-col gap-4 empty:hidden">
				{guest.allergies.length > 0 && (
					<p className="rounded-m border-[1.5px] border-allergy bg-allergy-bg px-3.5 py-2.5 text-allergy">
						<span className="text-sub font-semibold">{t("allergy")}</span>
						<span className="block text-section font-bold">{guest.allergies.join("・")}</span>
					</p>
				)}
				<EraseRequestNotice guest={guest} onErase={() => setOpen("erase")} />
				{guest.isBlocked && (
					<Notice tone="danger" title={t("blocked")}>
						{guest.blockedReason && <p>{t("blockedBody", { reason: guest.blockedReason })}</p>}
					</Notice>
				)}
				{guest.duplicates.length > 0 && (
					<SamePeople guest={guest} canMerge={canPress("guest:merge")} onMerge={setMerging} />
				)}
			</div>
			<div className="grid items-start gap-x-4 gap-y-5 lg:grid-cols-[minmax(0,1fr)_340px]">
				<div className="flex min-w-0 flex-col gap-5 lg:order-2">
					<Caution guest={guest} />
					<Contact guest={guest} />
					<Record guest={guest} />
					<Profile guest={guest} onMarketing={canWrite ? () => setOpen("marketing") : null} />
					{guest.merged.length > 0 && (
						<Section title={t("mergedTitle")}>
							<List>
								{guest.merged.map((other) => (
									<li key={other.id} className="flex items-center justify-between gap-3 py-2">
										<span className="flex min-w-0 flex-col">
											<span className="text-body font-semibold">{t("suffix", { name: other.name })}</span>
											{other.phoneLast4 && (
												<span className="text-note text-ink-3">{t("phoneLast4", { digits: other.phoneLast4 })}</span>
											)}
										</span>
										{canPress("guest:merge") && (
											<Button isBusy={isBusy} onClick={() => void split(other)}>
												{t("split")}
											</Button>
										)}
									</li>
								))}
							</List>
						</Section>
					)}
				</div>
				<VisitList guestId={guest.id} />
			</div>
			{open === "edit" && <GuestSheet guest={guest} onClose={close} onSaved={close} />}
			{open === "block" && <BlockDialog guest={guest} onClose={close} />}
			{open === "request" && <EraseRequestDialog guest={guest} onClose={close} />}
			{open === "marketing" && <MarketingDialog guest={guest} onClose={close} />}
			{open === "erase" && <EraseDialog guest={guest} onClose={close} />}
			{merging && <MergeGuestDialog guest={guest} other={merging} onClose={() => setMerging(null)} />}
		</Page>
	);
}

const SAME_SHOWN = 2;
function SamePeople({
	guest,
	canMerge,
	onMerge,
}: {
	guest: GuestDetail;
	canMerge: boolean;
	onMerge: (other: GuestCard) => void;
}) {
	const t = useT(guestMessages);
	const reason = { phone: t("samePhone"), email: t("sameEmail"), name: t("sameName") };
	const [isAll, setIsAll] = useState(false);
	// よくある名前では何人も並ぶ。来店の記録を画面の下へ押し出さない
	const shown = isAll ? guest.duplicates : guest.duplicates.slice(0, SAME_SHOWN);
	const rest = guest.duplicates.length - shown.length;
	return (
		<section aria-label={t("sameTitle")} className="rounded-m border border-line-strong px-3.5 py-2">
			<h2 className="py-1 text-body font-bold">{t("sameTitle")}</h2>
			<ul className="divide-y divide-line">
				{shown.map((other) => (
					<li key={other.id} className="flex flex-wrap items-center justify-between gap-x-4 gap-y-2 py-2">
						<span className="min-w-0 text-body">
							<span className="font-semibold">{t("suffix", { name: other.name })}</span>
							<span className="ml-3 text-note text-ink-3">
								{[
									reason[other.reason],
									other.phoneLast4 && t("phoneLast4", { digits: other.phoneLast4 }),
									`${t("visits")} ${t("visitCount", { n: other.visitCount })}`,
								]
									.filter(Boolean)
									.join(" / ")}
							</span>
						</span>
						{canMerge && <Button onClick={() => onMerge(other)}>{t("merge")}</Button>}
					</li>
				))}
			</ul>
			{rest > 0 && (
				<Button variant="quiet" className="-ml-3" onClick={() => setIsAll(true)}>
					{t("sameMore", { n: rest })}
				</Button>
			)}
		</section>
	);
}

const Lines = ({ children }: { children: ReactNode }) => (
	<span className="whitespace-pre-line [overflow-wrap:anywhere]">{children}</span>
);

function Caution({ guest }: { guest: GuestDetail }) {
	const t = useT(guestMessages);
	const none = <span className="text-ink-3">{t("none")}</span>;
	return (
		<Section title={t("caution")}>
			{guest.hidden.includes("sensitive") ? (
				<p className="text-body text-ink-3">{t("hiddenSensitive")}</p>
			) : (
				<Facts
					items={[
						{ label: t("preferences"), value: guest.preferences ? <Lines>{guest.preferences}</Lines> : none },
						{ label: t("note"), value: guest.note ? <Lines>{guest.note}</Lines> : none },
						// まとめた人の申し送りは混ぜずに、だれのものか分かるように出す
						...guest.merged.flatMap((other) =>
							[other.preferences, other.note]
								.filter((text): text is string => Boolean(text))
								.map((text, index) => ({
									label: index === 0 ? t("suffix", { name: other.name }) : "",
									value: <Lines>{text}</Lines>,
								})),
						),
					]}
				/>
			)}
		</Section>
	);
}

/** 丸ごとの電話とメールは、押した人にだけ出す。見た記録が残ることを先に書く */
function Contact({ guest }: { guest: GuestDetail }) {
	const t = useT(guestMessages);
	const { send, isBusy } = useSend("guests");
	const [contact, setContact] = useState<GuestContact | null>(null);
	const { phoneLast4, emailMasked } = guest.contact;
	const hasContact = phoneLast4 !== null || emailMasked !== null || guest.merged.length > 0;
	const reveal = async () => {
		const sent = await send<GuestContact>("POST", `/guests/${guest.id}/contact`, undefined, { isReadOnly: true });
		if (sent.ok) setContact(sent.data);
	};
	const link =
		"-my-2 inline-flex min-h-tap items-center gap-2 font-medium text-link hover-fine:underline hover-fine:underline-offset-4 [overflow-wrap:anywhere]";
	const phone = (value: string | null) =>
		value ? (
			<a href={`tel:${value}`} className={link}>
				<Phone aria-hidden className="size-4 shrink-0" />
				{formatPhone(value)}
			</a>
		) : (
			<span className="text-ink-3">{t("none")}</span>
		);
	const email = (value: string | null) =>
		value ? (
			<a href={`mailto:${value}`} className={link}>
				<Mail aria-hidden className="size-4 shrink-0" />
				{value}
			</a>
		) : (
			<span className="text-ink-3">{t("none")}</span>
		);
	return (
		<Section title={t("contact")}>
			<Facts
				items={
					contact
						? [
								{ label: t("phone"), value: phone(contact.phoneE164) },
								{ label: t("email"), value: email(contact.email) },
								...contact.others.flatMap((other) => [
									{
										label: t("suffix", { name: other.name }),
										value: (
											<span className="flex flex-col gap-3">
												{other.phoneE164 && phone(other.phoneE164)}
												{other.email && email(other.email)}
											</span>
										),
									},
								]),
							]
						: [
								{
									label: t("phone"),
									value: phoneLast4 ? (
										t("phoneLast4", { digits: phoneLast4 })
									) : (
										<span className="text-ink-3">{t("none")}</span>
									),
								},
								{ label: t("email"), value: emailMasked ?? <span className="text-ink-3">{t("none")}</span> },
							]
				}
			/>
			{guest.hidden.includes("contact") ? (
				<p className="text-note text-ink-3">{t("hiddenContact")}</p>
			) : (
				!contact &&
				hasContact && (
					<div className="flex flex-col items-start gap-1">
						<Button isBusy={isBusy} onClick={() => void reveal()}>
							{t("reveal")}
						</Button>
						<p className="text-note text-ink-3">{t("revealNote")}</p>
					</div>
				)
			)}
		</Section>
	);
}

function Record({ guest }: { guest: GuestDetail }) {
	const t = useT(guestMessages);
	const { ofMs } = useDateText();
	const money = useMoney();
	const times = (n: number) => t("visitCount", { n });
	const usual = [
		guest.usual.tables.length > 0 && t("usualTables", { tables: guest.usual.tables.join("・") }),
		guest.usual.partySize && t("usualParty", { n: guest.usual.partySize }),
		...guest.usual.courses,
	].filter(Boolean);
	return (
		<Section title={t("record")}>
			<Facts
				items={[
					{
						label: t("visits"),
						value: (
							<>
								<span className="text-section font-bold">{times(guest.visitCount)}</span>
								{guest.importedVisitCount > 0 && (
									<span className="ml-2 text-note text-ink-3">{t("imported", { n: guest.importedVisitCount })}</span>
								)}
							</>
						),
					},
					{ label: t("lastVisit"), value: guest.lastVisitMs === null ? t("never") : ofMs(guest.lastVisitMs) },
					...(guest.firstVisitMs === null ? [] : [{ label: t("first"), value: ofMs(guest.firstVisitMs) }]),
					{
						label: t("cancels"),
						value: (
							<>
								{times(guest.cancelCount)}
								<span className={cx("ml-3", guest.noShowCount > 0 && "font-bold text-warn")}>
									{t("noShows", { n: guest.noShowCount })}
								</span>
							</>
						),
					},
					...(usual.length > 0 ? [{ label: t("usual"), value: usual.join(" / ") }] : []),
					...(guest.spend && guest.spend.visits > 0
						? [
								{
									label: t("spend"),
									value: t("spendOf", {
										amount: money(guest.spend.amount, guest.spend.currency),
										n: guest.spend.visits,
									}),
								},
							]
						: []),
				]}
			/>
		</Section>
	);
}

function Profile({ guest, onMarketing }: { guest: GuestDetail; onMarketing: (() => void) | null }) {
	const t = useT(guestMessages);
	const { ofMs } = useDateText();
	const birthday = useBirthdayText()(guest.birthday);
	const items: { label: string; value: ReactNode }[] = [
		{ label: t("kana"), value: guest.nameKana },
		{ label: t("company"), value: guest.company },
		{ label: t("birthday"), value: birthday },
	].filter((item) => Boolean(item.value));
	if (!guest.isAnonymized) {
		items.push({
			label: t("marketing"),
			value: (
				<span className="flex flex-wrap items-center gap-x-3">
					<span>{t(guest.marketingOptIn ? "marketingOn" : "marketingOff")}</span>
					{guest.marketingChangedMs !== null && (
						<span className="text-note text-ink-3">
							{t("marketingSince", { date: ofMs(guest.marketingChangedMs, true) })}
						</span>
					)}
					{onMarketing && (
						<Button
							variant="quiet"
							className="-mx-4 -my-2 text-link! hover-fine:underline hover-fine:underline-offset-4"
							onClick={onMarketing}>
							{t("marketingChange")}
						</Button>
					)}
				</span>
			),
		});
	}
	if (guest.retainUntilMs !== null) {
		items.push({
			label: t("retain"),
			value: (
				<span className="flex flex-col">
					{ofMs(guest.retainUntilMs)}
					<span className="text-note text-ink-3">{t("retainNote")}</span>
				</span>
			),
		});
	}
	return items.length === 0 ? null : (
		<Section title={t("profile")}>
			<Facts items={items} />
		</Section>
	);
}
