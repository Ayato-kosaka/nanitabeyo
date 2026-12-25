import {
	BROADCAST_AUDIENCES,
	type BroadcastAudience,
	type BroadcastCount,
	type BroadcastDraft,
	type BroadcastList,
	type SaveBroadcastInput,
} from "@shared/contracts/messaging";
import { ArrowLeft } from "lucide-react";
import { useState } from "react";
import { useT } from "../../lib/i18n";
import {
	Button,
	ConfirmDialog,
	ErrorState,
	Field,
	Input,
	Notice,
	SaveBar,
	Select,
	showToast,
	Skeleton,
	Textarea,
} from "../../ui";
import { useRead, useSend } from "../guests/request";
import { audienceMessages, broadcastMessages, messagingMessages } from "./messages";

const BLANK: SaveBroadcastInput = { audience: "all", tag: null, subject: "", body: "" };
const MAX = { subject: 200, body: 4000 };

export function BroadcastEditor({
	id,
	list,
	saved,
	onClose,
}: {
	id: string;
	list: BroadcastList;
	saved: BroadcastDraft | null;
	onClose: () => void;
}) {
	const t = useT(broadcastMessages);
	const common = useT(messagingMessages);
	const audienceName = useT(audienceMessages);
	const { send, isBusy } = useSend("messages");
	const [base, setBase] = useState<SaveBroadcastInput>(saved ?? BLANK);
	const [draft, setDraft] = useState(base);
	const [isTried, setIsTried] = useState(false);
	const [isRemoving, setIsRemoving] = useState(false);
	const isDirty = (["audience", "tag", "subject", "body"] as const).some((key) => draft[key] !== base[key]);
	const errorOf = (key: "subject" | "body") =>
		draft[key].trim() === ""
			? isTried
				? common(key === "subject" ? "emptySubject" : "emptyBody")
				: null
			: draft[key].length > MAX[key]
				? common("tooLong", { max: MAX[key] })
				: null;
	const errors = [errorOf("subject"), errorOf("body")].filter(Boolean).length;
	// 使われなくなったタグの下書きでも、選んだものを失わない
	const tags = [...new Set([...list.tags, ...(draft.tag ? [draft.tag] : [])])];
	const save = async () => {
		setIsTried(true);
		if (errors > 0 || draft.subject.trim() === "" || draft.body.trim() === "") return;
		const input = { ...draft, subject: draft.subject.trim(), body: draft.body.trim() };
		const sent = await send("PUT", `/messages/broadcasts/${id}`, input);
		if (!sent.ok) return;
		setBase(input);
		setDraft(input);
		setIsTried(false);
		showToast({ message: t("saved") });
	};
	const remove = async () => {
		const sent = await send("DELETE", `/messages/broadcasts/${id}`);
		setIsRemoving(false);
		if (!sent.ok) return;
		showToast({ message: t("removed") });
		onClose();
	};
	return (
		<div className="flex flex-col gap-4">
			<Button
				variant="quiet"
				className="-ml-3 self-start"
				icon={<ArrowLeft aria-hidden className="size-5" />}
				onClick={onClose}>
				{t("toDrafts")}
			</Button>
			{list.missing.length > 0 && (
				<Notice tone="warn" title={t("missingTitle")}>
					<p>{list.missing.map((name) => t(name === "address" ? "missingAddress" : "missingContact")).join(" ")}</p>
				</Notice>
			)}
			<div className="grid gap-x-8 gap-y-6 xl:grid-cols-2">
				<div className="flex flex-col gap-5">
					<div className="flex flex-wrap gap-4">
						<Field label={t("audience")} className="min-w-56 flex-1">
							<Select
								value={draft.audience}
								onChange={(audience) =>
									setDraft({ ...draft, audience, tag: audience === "tag" ? (list.tags[0] ?? null) : null })
								}
								options={BROADCAST_AUDIENCES.filter((value) => value !== "tag" || tags.length > 0).map((value) => ({
									value,
									label: audienceName(value),
								}))}
							/>
						</Field>
						{draft.audience === "tag" && (
							<Field label={t("tag")} className="min-w-56 flex-1">
								<Select
									value={draft.tag}
									onChange={(tag) => setDraft({ ...draft, tag })}
									options={tags.map((value) => ({ value, label: value }))}
								/>
							</Field>
						)}
					</div>
					<Reach audience={{ audience: draft.audience, tag: draft.tag }} isStoreOnly={list.isStoreOnly} />
					<Field label={t("subject")} error={errorOf("subject")} isRequired>
						<Input value={draft.subject} onChange={(event) => setDraft({ ...draft, subject: event.target.value })} />
					</Field>
					<Field label={common("body")} error={errorOf("body")} isRequired>
						<Textarea
							rows={10}
							value={draft.body}
							onChange={(event) => setDraft({ ...draft, body: event.target.value })}
						/>
					</Field>
					{saved && (
						<Button variant="quiet" className="-ml-3 self-start !text-danger" onClick={() => setIsRemoving(true)}>
							{t("remove")}
						</Button>
					)}
				</div>
				<section aria-label={common("preview")} className="flex flex-col gap-3">
					<h3 className="text-body font-semibold">{common("preview")}</h3>
					<div className="flex flex-col gap-3 rounded-l border border-line-strong bg-surface-2 p-4 [overflow-wrap:anywhere]">
						<p className="border-b border-line-strong pb-3 text-body font-bold">
							{draft.subject || <span className="text-ink-3">{t("noSubject")}</span>}
						</p>
						<p className="text-body whitespace-pre-line">
							{draft.body || <span className="text-ink-3">{t("noBody")}</span>}
						</p>
						<p className="text-note whitespace-pre-line text-ink-3">{list.footer}</p>
					</div>
					<p className="text-note text-ink-3">{t("footerNote")}</p>
				</section>
			</div>
			<SaveBar
				isDirty={isDirty}
				isSaving={isBusy}
				errorCount={errors}
				onSave={() => void save()}
				onDiscard={() => {
					setDraft(base);
					setIsTried(false);
				}}
				saveLabel={t("save")}
			/>
			<ConfirmDialog
				isOpen={isRemoving}
				onClose={() => setIsRemoving(false)}
				onConfirm={() => void remove()}
				isBusy={isBusy}
				title={t("removeTitle")}
				body={t("removeBody")}
				confirmLabel={t("remove")}
			/>
		</div>
	);
}

/** 送信先の人数と、送らない人数の内訳 */
function Reach({ audience, isStoreOnly }: { audience: BroadcastAudience; isStoreOnly: boolean }) {
	const t = useT(broadcastMessages);
	const query = useRead<BroadcastCount>("messages", "/messages/broadcasts/audience", {
		query: { audience: audience.audience, tag: audience.tag ?? undefined },
	});
	const people = (n: number) => t("people", { n: n.toLocaleString() });
	if (query.isError && !query.data) return <ErrorState error={query.error} onRetry={() => void query.refetch()} />;
	const count = query.data;
	const reasons = ["noConsent", "stopped", "noEmail", "blocked", "sameEmail"] as const;
	return (
		<section aria-label={t("reach")} className="rounded-m border border-line-strong px-4 py-3">
			<div className="flex flex-wrap items-baseline justify-between gap-x-4">
				<span className="text-body font-semibold">{t("reach")}</span>
				<span aria-live="polite" className="text-title font-bold tabular-nums">
					{count ? people(count.reachable) : <Skeleton className="h-7 w-16" />}
				</span>
			</div>
			{count && (
				<>
					<p className="pb-2 text-note text-ink-3">{t("matched", { n: count.matched.toLocaleString() })}</p>
					<dl className="grid grid-cols-[auto_1fr] gap-x-4 gap-y-1 text-body">
						{reasons
							.filter((key) => count[key] > 0)
							.map((key) => (
								<div key={key} className="contents">
									<dt className="text-ink-2">{t(key)}</dt>
									<dd className="tabular-nums">{people(count[key])}</dd>
								</div>
							))}
					</dl>
				</>
			)}
			{isStoreOnly && <p className="pt-2 text-note text-ink-3">{t("storeOnly")}</p>}
		</section>
	);
}
