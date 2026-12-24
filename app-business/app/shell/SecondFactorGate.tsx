import { useEffect, useState, type FormEvent } from "react";
import { isApiError } from "../lib/api";
import { useT } from "../lib/i18n";
import {
	confirmSecondFactor,
	mountSecondFactorGate,
	redeemRecoveryCode,
	startSecondFactor,
	useSecondFactorRequest,
	verifySecondFactor,
} from "../lib/session";
import { Button, Dialog, Field, Input, Notice, Skeleton, showToast } from "../ui";
import { shellMessages } from "./messages";

type FailureKey = "factorWrong" | "factorRecoveryWrong" | "factorPaused" | "factorNetwork";
function failureKey(error: unknown, wrong: FailureKey): FailureKey {
	if (!isApiError(error)) return "factorNetwork";
	if (error.kind === "invalid") return wrong;
	return error.kind === "rate_limited" ? "factorPaused" : "factorNetwork";
}

/** 強い操作の前に出る «6 桁の数字»。画面は呼ばない（API が断ったときに apiFetch が出す） */
export function SecondFactorGate() {
	const t = useT(shellMessages);
	const request = useSecondFactorRequest();
	const [codes, setCodes] = useState<readonly string[] | null>(null);
	useEffect(mountSecondFactorGate, []);
	useEffect(() => {
		if (!request) setCodes(null);
	}, [request]);
	if (!request) return null;
	const title = codes ? t("factorCodesTitle") : request.step === "setup" ? t("factorSetupTitle") : t("factorTitle");
	return (
		// 復旧コードを控える前に閉じても登録は済んでいるので、通ったものとして返す
		<Dialog isOpen onClose={() => request.finish(codes !== null)} title={title}>
			{codes ? (
				<RecoveryCodes codes={codes} onDone={() => request.finish(true)} />
			) : request.step === "setup" ? (
				<Setup onDone={setCodes} />
			) : (
				<Verify onDone={() => request.finish(true)} />
			)}
		</Dialog>
	);
}

function CodeField({ label, value, onChange }: { label: string; value: string; onChange: (value: string) => void }) {
	return (
		<Field label={label}>
			<Input
				name="second-factor-code"
				inputMode="numeric"
				autoComplete="one-time-code"
				maxLength={6}
				value={value}
				onChange={(event) => onChange(event.target.value.replace(/\D/g, ""))}
			/>
		</Field>
	);
}

function useCodeForm(send: (code: string) => Promise<void>, wrong: FailureKey) {
	const [code, setCode] = useState("");
	const [failure, setFailure] = useState<FailureKey | null>(null);
	const [isBusy, setIsBusy] = useState(false);
	const submit = async (event: FormEvent) => {
		event.preventDefault();
		if (code === "" || isBusy) return;
		setIsBusy(true);
		setFailure(null);
		try {
			await send(code);
		} catch (error) {
			setFailure(failureKey(error, wrong));
			setCode("");
		} finally {
			setIsBusy(false);
		}
	};
	return { code, setCode, failure, isBusy, submit };
}

function Verify({ onDone }: { onDone: () => void }) {
	const t = useT(shellMessages);
	const [isRecovery, setIsRecovery] = useState(false);
	const form = useCodeForm(
		async (code) => {
			await (isRecovery ? redeemRecoveryCode(code) : verifySecondFactor(code));
			onDone();
		},
		isRecovery ? "factorRecoveryWrong" : "factorWrong",
	);
	return (
		<form className="flex flex-col gap-4" onSubmit={(event) => void form.submit(event)}>
			<p className="text-body text-ink-2">{isRecovery ? t("factorRecoveryBody") : t("factorBody")}</p>
			{form.failure && (
				<div role="alert">
					<Notice tone="danger">{t(form.failure)}</Notice>
				</div>
			)}
			{isRecovery ? (
				<Field label={t("factorRecoveryCode")}>
					<Input
						name="recovery-code"
						autoComplete="off"
						autoCapitalize="characters"
						maxLength={12}
						value={form.code}
						onChange={(event) => form.setCode(event.target.value)}
					/>
				</Field>
			) : (
				<CodeField label={t("factorCode")} value={form.code} onChange={form.setCode} />
			)}
			<Button type="submit" variant="primary" size="l" isFullWidth isBusy={form.isBusy}>
				{t("factorVerify")}
			</Button>
			<Button
				variant="quiet"
				onClick={() => {
					setIsRecovery(!isRecovery);
					form.setCode("");
				}}>
				{isRecovery ? t("factorUseApp") : t("factorUseRecovery")}
			</Button>
		</form>
	);
}

function Setup({ onDone }: { onDone: (recoveryCodes: readonly string[]) => void }) {
	const t = useT(shellMessages);
	const [enrollment, setEnrollment] = useState<{ image: string; secret: string } | null>(null);
	const [hasFailed, setHasFailed] = useState(false);
	useEffect(() => {
		let isCurrent = true;
		void (async () => {
			try {
				const { uri, secret } = await startSecondFactor();
				// 画像を外の作成サービスに頼まない（鍵がそのまま相手に渡る）
				const { toDataURL } = await import("qrcode");
				const image = await toDataURL(uri, { margin: 2, width: 200 });
				if (isCurrent) setEnrollment({ image, secret });
			} catch {
				if (isCurrent) setHasFailed(true);
			}
		})();
		return () => {
			isCurrent = false;
		};
	}, []);
	const form = useCodeForm(async (code) => onDone((await confirmSecondFactor(code)).recoveryCodes), "factorWrong");
	const failure = hasFailed ? "factorNetwork" : form.failure;
	return (
		<form className="flex flex-col gap-4" onSubmit={(event) => void form.submit(event)}>
			<p className="text-body text-ink-2">{t("factorSetupBody")}</p>
			{failure && (
				<div role="alert">
					<Notice tone="danger">{t(failure)}</Notice>
				</div>
			)}
			{enrollment ? (
				<>
					<img
						src={enrollment.image}
						alt={t("factorSetupQr")}
						width={200}
						height={200}
						className="self-center rounded-m border border-line"
					/>
					<div>
						<p className="text-note text-ink-3">{t("factorSetupKey")}</p>
						<p className="font-semibold break-all select-all">{enrollment.secret.replace(/(.{4})(?=.)/g, "$1 ")}</p>
					</div>
				</>
			) : (
				!hasFailed && <Skeleton className="size-50 self-center" />
			)}
			{enrollment && (
				<>
					<CodeField label={t("factorSetupCode")} value={form.code} onChange={form.setCode} />
					<Button type="submit" variant="primary" size="l" isFullWidth isBusy={form.isBusy}>
						{t("factorSetupDone")}
					</Button>
				</>
			)}
		</form>
	);
}

function RecoveryCodes({ codes, onDone }: { codes: readonly string[]; onDone: () => void }) {
	const t = useT(shellMessages);
	return (
		<>
			<p className="text-body text-ink-2">{t("factorCodesBody")}</p>
			<ul className="grid grid-cols-2 gap-x-4 gap-y-2 rounded-m border border-line p-4 text-body font-semibold tabular-nums select-all">
				{codes.map((code) => (
					<li key={code}>{code}</li>
				))}
			</ul>
			<div className="flex flex-wrap justify-end gap-2">
				<Button
					onClick={() =>
						void navigator.clipboard
							.writeText(codes.join("\n"))
							.then(() => showToast({ message: t("factorCopied") }))
							.catch(() => {})
					}>
					{t("factorCopy")}
				</Button>
				<Button variant="primary" onClick={onDone}>
					{t("factorCodesDone")}
				</Button>
			</div>
		</>
	);
}
