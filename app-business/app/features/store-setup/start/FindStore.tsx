import { useQuery } from "@tanstack/react-query";
import { useState } from "react";
import type { StoreCandidate } from "@shared/contracts/stores";
import { apiFetch } from "../../../lib/api";
import { useT } from "../../../lib/i18n";
import { toE164 } from "../../../lib/phone";
import type { StoreSummary } from "../../../lib/store";
import { Button, ErrorState, List, ListRow, Page, SearchField, Section, SkeletonRows, useDebounced } from "../../../ui";
import { findMessages } from "./messages";
import { RegisterForm } from "./RegisterForm";

/** 半分以上が数字なら電話とみなす（«24時間餃子» のような店名を電話と読まない） */
export function searchKindOf(text: string): "name" | "phone" {
	const digits = text.normalize("NFKC").replace(/[\s()+-]/g, "");
	return /^\d{4,}$/.test(digits) ? "phone" : "name";
}

export type Chosen =
	| { kind: "found"; candidate: StoreCandidate }
	| { kind: "new"; name: string }
	| { kind: "practice" };

/** 店を探して選ぶ。外の地図サービスには聞かず、なに食べよに載っている店の中だけを探す */
export function FindStore({ unfinished }: { unfinished: readonly StoreSummary[] }) {
	const t = useT(findMessages);
	const [text, setText] = useState("");
	const [chosen, setChosen] = useState<Chosen | null>(null);
	const asked = useDebounced(text.trim(), 300);
	const kind = searchKindOf(asked);
	const isReady = kind === "phone" ? toE164(asked) !== null : asked.length >= 2;
	const candidates = useQuery({
		queryKey: ["store-candidates", kind, asked],
		enabled: isReady,
		networkMode: "always",
		staleTime: 60_000,
		queryFn: ({ signal }) =>
			apiFetch<StoreCandidate[]>("/v1/business/store-candidates", { query: { [kind]: asked }, signal }),
	});
	if (chosen) return <RegisterForm chosen={chosen} onBack={() => setChosen(null)} />;
	const found = isReady ? candidates.data : undefined;
	return (
		<Page title={t("title")} lead={t("lead")} width="form">
			{unfinished.length > 0 && (
				<Section title={t("mine")}>
					<List label={t("mine")}>
						{unfinished.map((store) => (
							<ListRow key={store.id} to={`/app/start?store=${store.id}`} title={store.name} trailing={t("resume")} />
						))}
					</List>
				</Section>
			)}
			<Section>
				<SearchField label={t("search")} value={text} onChange={setText} />
				{!isReady ? (
					<p className="text-note text-ink-3">{asked !== "" && kind === "phone" ? t("badPhone") : t("searchHint")}</p>
				) : candidates.isError ? (
					<ErrorState error={candidates.error} onRetry={() => void candidates.refetch()} />
				) : !found ? (
					<SkeletonRows count={4} />
				) : found.length === 0 ? (
					<div className="py-2">
						<p className="text-body font-semibold">{t("none", { text: asked })}</p>
						<p className="text-note text-ink-3">{t("noneHint")}</p>
					</div>
				) : (
					<List label={t("results")}>
						{found.map((candidate) => (
							<ListRow
								key={candidate.id}
								onClick={() => setChosen({ kind: "found", candidate })}
								title={candidate.name}
								description={
									<>
										{candidate.address}
										{candidate.isVerifiedByOther && (
											<span className="block font-semibold text-ink-2">{t("taken")}</span>
										)}
									</>
								}
							/>
						))}
					</List>
				)}
				{found && kind === "name" && Array.from(asked).length < 3 && (
					<p className="text-note text-ink-3">{t("prefixOnly")}</p>
				)}
				{found && (
					<div className="flex flex-wrap items-center justify-between gap-3 pt-2">
						<span className="text-body text-ink-3">{found.length > 0 && t("notHere")}</span>
						<Button onClick={() => setChosen({ kind: "new", name: kind === "name" ? asked : "" })}>
							{t("register")}
						</Button>
					</div>
				)}
			</Section>
			<Section className="border-t border-line pt-5">
				<div className="flex flex-wrap items-center justify-between gap-3">
					<p className="flex-1 basis-60 text-note text-ink-3">{t("practiceHint")}</p>
					<Button variant="quiet" onClick={() => setChosen({ kind: "practice" })}>
						{t("practice")}
					</Button>
				</div>
			</Section>
		</Page>
	);
}
