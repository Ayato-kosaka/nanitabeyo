import { Phone } from "lucide-react";
import { cx } from "../../lib/cx";
import { isApiError } from "../../lib/api";
import { formatPhone } from "../../lib/phone";
import { Button, Skeleton } from "../../ui";
import { guestProblem } from "./api";
import { useGuestT } from "./format";

/** 店へ電話する。ネットで済まないときの、いつもの行き先 */
export function CallLink({ phone, isMain }: { phone: string; isMain?: boolean }) {
	const t = useGuestT();
	return (
		<a
			href={`tel:${phone}`}
			className={cx(
				"inline-flex min-h-[52px] items-center justify-center gap-2 rounded-m px-5 text-section no-underline",
				isMain
					? "bg-cta font-bold text-on-cta hover-fine:bg-cta-press active:bg-cta-press"
					: "border border-line-input bg-surface font-semibold text-ink hover-fine:bg-surface-2 active:bg-surface-2",
			)}>
			<Phone aria-hidden className="size-5" />
			{t("call")}
			<span className={isMain ? undefined : "font-normal"}>{formatPhone(phone)}</span>
		</a>
	);
}

/** ページごと開けなかったとき。notFound はリンクの種類で言うことが違う */
export function GuestPageError({
	error,
	onRetry,
	notFound,
}: {
	error: unknown;
	onRetry: () => void;
	notFound: "store" | "link";
}) {
	const t = useGuestT();
	const isNotFound = isApiError(error) && (error.kind === "not_found" || error.kind === "invalid");
	const title = isNotFound ? (notFound === "store" ? "storeNotFoundTitle" : "linkNotFoundTitle") : "errorTitle";
	const body = isNotFound
		? notFound === "store"
			? "storeNotFoundBody"
			: "linkNotFoundBody"
		: guestProblem(error) === "reasonOther"
			? "errorServer"
			: guestProblem(error);
	return (
		<div role="alert" className="flex flex-col items-start gap-3 pt-10">
			<h1 className="text-title leading-title font-bold">{t(title)}</h1>
			<p className="text-ink-2">{t(body)}</p>
			{!isNotFound && (
				<Button size="l" onClick={onRetry} className="mt-2">
					{t("retry")}
				</Button>
			)}
		</div>
	);
}

export function GuestPageSkeleton({ kind = "book" }: { kind?: "book" | "facts" }) {
	const t = useGuestT();
	return (
		<div role="status" aria-label={t("loading")} className="flex flex-col gap-6 pt-6">
			<Skeleton className="h-14 w-2/3" />
			{kind === "facts" ? (
				<div className="flex flex-col gap-3">
					{Array.from({ length: 4 }, (_, index) => (
						<Skeleton key={index} className="h-6 w-4/5" />
					))}
				</div>
			) : (
				<>
					<Skeleton className="h-11 w-44" />
					<div className="flex gap-2">
						{Array.from({ length: 5 }, (_, index) => (
							<Skeleton key={index} className="h-[68px] flex-1" />
						))}
					</div>
					<div className="grid grid-cols-4 gap-2">
						{Array.from({ length: 12 }, (_, index) => (
							<Skeleton key={index} className="h-11" />
						))}
					</div>
				</>
			)}
		</div>
	);
}
