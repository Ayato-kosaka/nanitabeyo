import { Plus } from "lucide-react";
import { useState, type FormEvent } from "react";
import { slugInput, type EntryLink, type StoreLinks } from "@shared/contracts/stores";
import { useT } from "../../../lib/i18n";
import { useStore } from "../../../lib/store";
import {
	Badge,
	Button,
	ConfirmDialog,
	Field,
	Input,
	LinkButton,
	List,
	Notice,
	Section,
	Sheet,
	showToast,
} from "../../../ui";
import { useStoreSend } from "../api";
import { commonMessages } from "../messages";
import { FormError } from "../SettingsPage";
import { linkMessages } from "./messages";
import { downloadQr, QrCode } from "./QrCode";
import { UrlRow } from "./UrlRow";
import { bookingUrl, storePageUrl } from "./urls";

type Target = { name: string; url: string; fileName: string };

export function LinksView({ links }: { links: StoreLinks }) {
	const t = useT(linkMessages);
	const { store } = useStore();
	const [isEditing, setIsEditing] = useState(false);
	const [qr, setQr] = useState<Target | null>(null);
	const { slug } = links;
	return (
		<>
			{!links.isPublished && (
				<div className="pb-5">
					<Notice
						tone="warn"
						title={t("notPublished")}
						action={<LinkButton to={`/app/start?store=${store.id}&step=publish`}>{t("openSetup")}</LinkButton>}>
						{t("notPublishedHint")}
					</Notice>
				</div>
			)}
			<Section title={t("page")}>
				{slug === null || isEditing ? (
					<SlugForm links={links} onDone={() => setIsEditing(false)} />
				) : (
					<div className="flex flex-col gap-4 sm:flex-row">
						<QrCode url={bookingUrl(slug)} label={t("qrOf", { name: t("page") })} className="size-40 shrink-0" />
						<div className="flex min-w-0 flex-1 flex-col gap-3">
							<UrlRow url={bookingUrl(slug)} openLabel={t("open")} />
							<div className="flex flex-wrap gap-2">
								<Button onClick={() => void downloadQr(bookingUrl(slug), `yoyaku-${slug}.png`)}>{t("download")}</Button>
								<Button variant="quiet" onClick={() => setIsEditing(true)}>
									{t("slugChange")}
								</Button>
							</div>
							<p className="text-note text-ink-3">{t("sheetNote")}</p>
						</div>
					</div>
				)}
			</Section>
			{slug !== null && <EntryLinks slug={slug} links={links.links} onShowQr={setQr} />}
			{links.restaurantId && (
				<Section title={t("restaurantPage")} description={t("restaurantPageHint")}>
					<UrlRow url={storePageUrl(`/restaurant/${links.restaurantId}`)} openLabel={t("open")} />
				</Section>
			)}
			<Sheet
				isOpen={qr !== null}
				onClose={() => setQr(null)}
				title={qr?.name ?? ""}
				description={t("sheetNote")}
				footer={
					<Button variant="primary" onClick={() => qr && void downloadQr(qr.url, qr.fileName)}>
						{t("download")}
					</Button>
				}>
				{qr && (
					<div className="flex flex-col gap-4">
						<QrCode url={qr.url} label={t("qrOf", { name: qr.name })} className="aspect-square w-full" />
						<p className="text-note break-all text-ink-3">{qr.url}</p>
					</div>
				)}
			</Sheet>
		</>
	);
}

function SlugForm({ links, onDone }: { links: StoreLinks; onDone: () => void }) {
	const t = useT(linkMessages);
	const common = useT(commonMessages);
	const { store } = useStore();
	const { send, isBusy } = useStoreSend(store.id);
	const [text, setText] = useState(links.slug ?? links.suggestedSlug);
	const [error, setError] = useState<string | null>(null);
	const [isAsking, setIsAsking] = useState(false);
	const save = async (slug: string) => {
		const result = await send("PUT", "/booking-links/slug", { slug });
		setIsAsking(false);
		if (!result.ok) return setError(result.error);
		showToast({ message: t("slugSaved") });
		onDone();
	};
	const submit = (event: FormEvent) => {
		event.preventDefault();
		const parsed = slugInput.safeParse({ slug: text });
		if (!parsed.success) {
			const isReserved = parsed.error.issues.every((issue) => issue.message === "reserved");
			return setError(isReserved ? t("slugReserved") : t("slugBad"));
		}
		setError(null);
		if (parsed.data.slug === links.slug) return onDone();
		if (links.slug === null) void save(parsed.data.slug);
		else setIsAsking(true);
	};
	return (
		<form onSubmit={submit} className="flex max-w-form flex-col gap-3">
			{links.slug === null && <p className="text-body">{t("noSlug")}</p>}
			<Field label={t("slugLabel")} hint={t("slugHint")} error={error}>
				<Input
					value={text}
					maxLength={50}
					autoCapitalize="none"
					autoCorrect="off"
					spellCheck={false}
					onChange={(event) => setText(event.target.value)}
				/>
			</Field>
			<p className="text-note break-all text-ink-3">{bookingUrl(text.trim().toLowerCase() || "…")}</p>
			<div className="flex flex-wrap gap-2">
				<Button type="submit" variant="primary" isBusy={isBusy}>
					{t("slugSave")}
				</Button>
				{links.slug !== null && (
					<Button variant="quiet" onClick={onDone}>
						{common("cancel")}
					</Button>
				)}
			</div>
			<ConfirmDialog
				isOpen={isAsking}
				onClose={() => setIsAsking(false)}
				onConfirm={() => void save(text.trim().toLowerCase())}
				title={t("slugChangeTitle")}
				body={t("slugChangeBody")}
				confirmLabel={t("slugChange")}
				isDanger
				isBusy={isBusy}
			/>
		</form>
	);
}

function EntryLinks({
	slug,
	links,
	onShowQr,
}: {
	slug: string;
	links: readonly EntryLink[];
	onShowQr: (target: Target) => void;
}) {
	const t = useT(linkMessages);
	const { store } = useStore();
	const { send, isBusy } = useStoreSend(store.id);
	const [name, setName] = useState("");
	const [error, setError] = useState<string | null>(null);
	/** 通信が切れて押し直しても 2 つできない */
	const [id, setId] = useState(() => crypto.randomUUID());
	const add = async (event: FormEvent) => {
		event.preventDefault();
		if (name.trim() === "") return;
		setError(null);
		const result = await send("POST", "/booking-links", { id, name: name.trim() });
		if (!result.ok) return setError(result.error);
		setName("");
		setId(crypto.randomUUID());
		showToast({ message: t("added") });
	};
	const setActive = async (link: EntryLink, isActive: boolean) => {
		setError(null);
		const result = await send("PATCH", `/booking-links/${link.id}`, { isActive });
		if (!result.ok) setError(result.error);
	};
	return (
		<Section title={t("links")} description={t("linksHint")}>
			<FormError text={error} />
			{links.length === 0 ? (
				<p className="text-body text-ink-3">{t("none")}</p>
			) : (
				<List label={t("links")}>
					{links.map((link) => {
						const url = bookingUrl(slug, { entryCode: link.code });
						return (
							<li key={link.id} className="flex flex-col gap-2 py-3">
								<div className="flex flex-wrap items-center gap-x-3 gap-y-1">
									<span className="min-w-0 text-body font-semibold break-words">{link.name}</span>
									{!link.isActive && <Badge>{t("stopped")}</Badge>}
									<span className="text-note text-ink-3">{t("count", { n: link.reservationCount })}</span>
									<span className="ml-auto flex">
										{link.isActive && (
											<Button
												variant="quiet"
												aria-label={t("qrOf", { name: link.name })}
												onClick={() => onShowQr({ name: link.name, url, fileName: `yoyaku-${link.code}.png` })}>
												{t("showQr")}
											</Button>
										)}
										<Button
											variant="quiet"
											isBusy={isBusy}
											aria-label={`${link.name}: ${link.isActive ? t("stop") : t("resume")}`}
											onClick={() => void setActive(link, !link.isActive)}>
											{link.isActive ? t("stop") : t("resume")}
										</Button>
									</span>
								</div>
								{link.isActive && <UrlRow url={url} openLabel={t("open")} />}
							</li>
						);
					})}
				</List>
			)}
			<form onSubmit={(event) => void add(event)} className="flex max-w-form items-start gap-2 pt-1">
				<Field label={t("linkName")} hint={t("linkNameHint")} className="flex-1">
					<Input value={name} maxLength={60} onChange={(event) => setName(event.target.value)} />
				</Field>
				<Button type="submit" className="mt-7" isBusy={isBusy} icon={<Plus aria-hidden className="size-4" />}>
					{t("add")}
				</Button>
			</form>
		</Section>
	);
}
