import { Check, ChevronLeft } from "lucide-react";
import { useCallback, useEffect, useRef } from "react";
import { useSearchParams } from "react-router";
import type { SetupStatus, StoreFloor } from "@shared/contracts/stores";
import { SETUP_STEPS, type SetupStep } from "@shared/domain/storeSetup";
import { cx } from "../../../lib/cx";
import { useT } from "../../../lib/i18n";
import type { StoreSummary } from "../../../lib/store";
import { Badge, Button, LinkButton, Notice } from "../../../ui";
import { useSettingsQuery, useStoreSend } from "../api";
import { Loaded } from "../SettingsPage";
import { VerifyPanel } from "../verify/VerifyPanel";
import { verifyMessages } from "../verify/messages";
import { AgreementStep } from "./AgreementStep";
import { ContactsStep } from "./ContactsStep";
import { HoursStep } from "./HoursStep";
import { stepNames, wizardMessages } from "./messages";
import { PublishStep } from "./PublishStep";
import { ReceptionStep } from "./ReceptionStep";
import { SeatCounter } from "./SeatCounter";
import type { StepProps } from "./steps";
import { TrialStep } from "./TrialStep";

type Screen = SetupStep | "publish";
const isScreen = (value: string | null): value is Screen =>
	value === "publish" || SETUP_STEPS.includes(value as SetupStep);
const PAGES: Partial<Record<SetupStep, string>> = {
	hours: "page/hours",
	seats: "settings/floor",
	reception: "settings/reception",
	verify: "verify",
};

/** はじめての設定。どこで閉じても、入れた所までは保存されていて、続きから開く */
export function SetupWizard({ store }: { store: StoreSummary }) {
	const setup = useSettingsQuery<SetupStatus>(store.id, "/setup");
	return <Loaded query={setup}>{(data) => <Wizard store={store} setup={data} />}</Loaded>;
}

/** いまの段の次で、まだ済んでいない 1 つ。最後まで見たら先頭へ戻り、全部済みなら公開へ */
export function nextScreen(steps: SetupStatus["steps"], from: SetupStep): Screen {
	const at = steps.findIndex((item) => item.step === from);
	const later = steps.slice(at + 1).find((item) => item.state === "todo");
	return later?.step ?? steps.find((item) => item.state === "todo" && item.step !== from)?.step ?? "publish";
}

function Wizard({ store, setup }: { store: StoreSummary; setup: SetupStatus }) {
	const t = useT(wizardMessages);
	const name = useT(stepNames);
	const verify = useT(verifyMessages);
	const [params, setParams] = useSearchParams();
	const { send, isBusy } = useStoreSend(store.id);
	const heading = useRef<HTMLHeadingElement>(null);
	const asked = params.get("step");
	const screen: Screen = isScreen(asked) ? asked : (setup.next ?? "publish");
	const open = useCallback(
		(next: Screen) => {
			setParams({ store: store.id, step: next });
			// 段が変わったことを、画面の上と読み上げの両方で伝える
			requestAnimationFrame(() => {
				scrollTo({ top: 0 });
				heading.current?.focus({ preventScroll: true });
			});
		},
		[setParams, store.id],
	);
	// 開いた段を URL に残す。残さないと、保存で «次» が変わった瞬間に、いま見ている段が入れ替わる
	useEffect(() => {
		if (!isScreen(asked)) setParams({ store: store.id, step: screen }, { replace: true });
	}, [asked, screen, setParams, store.id]);

	const steps = setup.steps;
	const state = steps.find((item) => item.step === screen)?.state;
	const doneCount = steps.filter((item) => item.state === "done").length;
	const goNext = () => screen !== "publish" && open(nextScreen(steps, screen));
	const skip = async () => {
		if (screen === "publish") return;
		const result = await send("PUT", "/setup/steps", { step: screen, state: "skipped" });
		if (result.ok) goNext();
	};
	const props: StepProps = { storeId: store.id, timeZone: store.timeZone, setup, onDone: goNext };
	const page = screen === "publish" ? undefined : PAGES[screen];
	const index = screen === "publish" ? steps.length : steps.findIndex((item) => item.step === screen);
	const previous: Screen | undefined = index > 0 ? steps[index - 1]!.step : undefined;
	return (
		<div className="mx-auto grid w-full max-w-[1040px] gap-x-12 px-gutter py-6 md:grid-cols-[240px_minmax(0,1fr)]">
			<header className="flex flex-col gap-1 pb-5 md:sticky md:top-6 md:self-start">
				<p className="text-note text-ink-3">{t("title")}</p>
				<div className="flex flex-wrap items-center gap-2">
					<p className="text-section font-bold break-words">{setup.store.name}</p>
					{setup.store.isDemo && <Badge>{t("demoStore")}</Badge>}
				</div>
				<div className="flex items-center gap-3 pt-1 md:hidden">
					<div
						role="progressbar"
						aria-label={t("title")}
						aria-valuemin={0}
						aria-valuemax={steps.length}
						aria-valuenow={doneCount}
						className="h-1.5 flex-1 overflow-hidden rounded-full bg-surface-3">
						<div className="h-full bg-ok" style={{ width: `${(doneCount / steps.length) * 100}%` }} />
					</div>
					<span className="text-note font-semibold">{t("progress", { n: doneCount, total: steps.length })}</span>
				</div>
				<nav aria-label={t("steps")} className="pt-3 max-md:hidden">
					<ol className="flex flex-col gap-0.5">
						{[...steps, { step: "publish" as const, state: setup.publish.isPublished ? "done" : "todo" }].map(
							(item) => (
								<li key={item.step}>
									<button
										type="button"
										aria-current={item.step === screen ? "step" : undefined}
										onClick={() => open(item.step)}
										className={cx(
											"flex min-h-tap w-full items-center gap-2.5 rounded-m px-2.5 text-left text-body hover-fine:bg-surface-2",
											item.step === screen && "bg-surface-2 font-bold",
										)}>
										{item.state === "done" ? (
											<Check aria-hidden className="size-4.5 shrink-0 text-ok" />
										) : (
											<span aria-hidden className="mx-0.5 size-3.5 shrink-0 rounded-full border border-line-input" />
										)}
										<span className="flex-1">{name(item.step)}</span>
										<span className="relative text-sub text-ink-3">
											{item.state === "skipped" ? (
												t("skipped")
											) : (
												<span className="sr-only">{t(item.state as "done")}</span>
											)}
										</span>
									</button>
								</li>
							),
						)}
					</ol>
					<LinkButton variant="quiet" className="mt-3 !px-2.5" to={`/app/${store.id}/ledger`}>
						{t("openLedger")}
					</LinkButton>
				</nav>
			</header>
			<main className="flex min-w-0 flex-col gap-5">
				<div className="flex items-start gap-1">
					{previous && (
						<button
							type="button"
							aria-label={name(previous)}
							onClick={() => open(previous)}
							className="-ml-3 flex size-tap shrink-0 items-center justify-center md:hidden">
							<ChevronLeft aria-hidden className="size-5" />
						</button>
					)}
					<h1 ref={heading} tabIndex={-1} className="flex min-h-tap items-center text-title font-bold outline-none">
						{name(screen)}
					</h1>
				</div>
				{screen === "verify" && (
					<>
						<p className="text-body text-ink-3">{verify("lead")}</p>
						<VerifyPanel storeId={store.id} timeZone={store.timeZone} />
						{state === "done" && (
							<Button variant="primary" size="l" className="self-start" onClick={goNext}>
								{t("next")}
							</Button>
						)}
					</>
				)}
				{screen === "agreement" && <AgreementStep {...props} />}
				{screen === "hours" && <HoursStep {...props} />}
				{screen === "seats" && <SeatsStep {...props} />}
				{screen === "reception" && <ReceptionStep {...props} />}
				{screen === "contacts" && <ContactsStep {...props} />}
				{screen === "trial" && <TrialStep {...props} />}
				{screen === "publish" && <PublishStep {...props} onOpenStep={open} />}
				{screen !== "publish" && (
					<footer className="flex flex-wrap items-center gap-2 border-t border-line pt-4">
						{state !== "done" && (
							<Button variant="quiet" className="-ml-4" isBusy={isBusy} onClick={() => void skip()}>
								{t("skip")}
							</Button>
						)}
						{page && state === "done" && screen !== "verify" && (
							<LinkButton variant="quiet" className="-ml-4" to={`/app/${store.id}/${page}`}>
								{t("editMore")}
							</LinkButton>
						)}
						<LinkButton variant="quiet" className="ml-auto md:hidden" to={`/app/${store.id}/ledger`}>
							{t("openLedger")}
						</LinkButton>
					</footer>
				)}
			</main>
		</div>
	);
}

function SeatsStep({ storeId, onDone }: StepProps) {
	const t = useT(wizardMessages);
	const floor = useSettingsQuery<StoreFloor>(storeId, "/floor");
	return (
		<Loaded query={floor}>
			{({ tables }) => {
				const active = tables.filter((table) => table.isActive);
				if (active.length === 0) return <SeatCounter storeId={storeId} onDone={onDone} />;
				return (
					<div className="flex flex-col gap-5">
						<Notice tone="ok">
							{t("seatsDone", {
								tables: active.length,
								seats: active.reduce((sum, table) => sum + table.maxParty, 0),
							})}
						</Notice>
						<Button variant="primary" size="l" className="self-start" onClick={onDone}>
							{t("next")}
						</Button>
					</div>
				);
			}}
		</Loaded>
	);
}
