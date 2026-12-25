import { useEffect, useState, type FormEvent, type ReactNode } from "react";
import { Navigate, useNavigate, useSearchParams } from "react-router";
import { isApiError } from "../../lib/api";
import { env, hasSupabase } from "../../lib/env";
import { useT } from "../../lib/i18n";
import {
	registerDevice,
	resolveNextPath,
	sendEmailCode,
	sendPasswordReset,
	signInWithDevToken,
	signInWithGoogle,
	signInWithPassword,
	signInWithSso,
	signUpWithPassword,
	useSession,
	verifyEmailCode,
	type SignInResult,
} from "../../lib/session";
import { Button, Field, Input, LinkButton, Notice, Textarea } from "../../ui";
import { AuthFrame } from "./frame";
import { authMessages, failureMessages } from "./messages";

export const meta = () => [{ title: "ログイン | なに食べよ 店舗管理画面" }, { name: "robots", content: "noindex" }];

type Step = "password" | "code" | "enter_code" | "reset_sent" | "sso" | "device";
const textLink =
	"inline-flex min-h-tap items-center text-left text-body font-medium text-link hover-fine:underline hover-fine:underline-offset-4";

export default function LoginScreen() {
	const t = useT(authMessages);
	const failure = useT(failureMessages);
	const session = useSession();
	const navigate = useNavigate();
	const [params, setParams] = useSearchParams();
	const isSignUp = params.get("mode") === "signup";
	const next = resolveNextPath(params.get("next"), isSignUp ? "/app/start" : "/app");
	const [step, setStep] = useState<Step>("password");
	const [email, setEmail] = useState("");
	const [password, setPassword] = useState("");
	const [isPasswordShown, setIsPasswordShown] = useState(false);
	const [code, setCode] = useState("");
	const [errors, setErrors] = useState<{ email?: string; password?: string; form?: string }>({});
	const [isBusy, setIsBusy] = useState(false);
	// 事前に作った HTML には URL の ?mode が入っていない。読めるようになってから題を出し分ける
	const [isMounted, setIsMounted] = useState(false);
	useEffect(() => setIsMounted(true), []);

	if (isMounted && session.status === "signed_in" && !session.needsReauth) return <Navigate to={next} replace />;

	const run = async (action: () => Promise<SignInResult>, onDone?: () => void) => {
		setIsBusy(true);
		setErrors({});
		const result = await action().catch((): SignInResult => ({ ok: false, reason: "network" }));
		setIsBusy(false);
		if (!result.ok) setErrors({ form: failure(result.reason) });
		else onDone?.();
	};
	const requireEmail = () => {
		if (/^\S+@\S+\.\S+$/.test(email.trim())) return true;
		setErrors({ email: t("requiredEmail") });
		return false;
	};
	const submitPassword = (event: FormEvent) => {
		event.preventDefault();
		if (!requireEmail()) return;
		if (password === "") return setErrors({ password: t("requiredPassword") });
		if (isSignUp && password.length < 12) return setErrors({ password: t("shortPassword") });
		void run(
			() => (isSignUp ? signUpWithPassword(email.trim(), password, next) : signInWithPassword(email.trim(), password)),
			() => isSignUp && setStep("enter_code"),
		);
	};
	const sendCode = (event?: FormEvent) => {
		event?.preventDefault();
		if (!requireEmail()) return;
		void run(
			() => sendEmailCode(email.trim(), isSignUp),
			() => setStep("enter_code"),
		);
	};
	const goTo = (target: Step) => {
		setErrors({});
		setStep(target);
	};
	const switchMode = () => {
		goTo("password");
		setParams(
			(current) => {
				if (isSignUp) current.delete("mode");
				else current.set("mode", "signup");
				return current;
			},
			{ replace: true },
		);
	};

	const emailField = (
		<Field label={t("email")} error={errors.email}>
			<Input
				type="email"
				name="email"
				autoComplete="email"
				inputMode="email"
				value={email}
				onChange={(event) => setEmail(event.target.value)}
			/>
		</Field>
	);
	const formError = errors.form && (
		<div role="alert">
			<Notice tone="danger">{errors.form}</Notice>
		</div>
	);

	const revokedNotice = isMounted && session.status === "signed_out" && session.wasRevoked && (
		<div role="status">
			<Notice tone="danger">{t("revoked")}</Notice>
		</div>
	);

	if (step === "device") return <DeviceForm onBack={() => goTo("password")} onDone={() => void navigate("/app")} />;

	let body: ReactNode;
	if (!hasSupabase) {
		body = <Notice>{t("noAuth")}</Notice>;
	} else if (step === "enter_code") {
		body = (
			<form
				className="flex flex-col gap-4"
				onSubmit={(event) => {
					event.preventDefault();
					void run(() => verifyEmailCode(email.trim(), code));
				}}>
				<p>{t("codeSent", { email: email.trim() })}</p>
				{formError}
				<Field label={t("codeLabel")}>
					<Input
						name="code"
						inputMode="numeric"
						autoComplete="one-time-code"
						maxLength={6}
						value={code}
						onChange={(event) => setCode(event.target.value.replace(/\D/g, ""))}
					/>
				</Field>
				<Button type="submit" variant="primary" size="l" isBusy={isBusy} isFullWidth>
					{t("verify")}
				</Button>
				<div className="flex gap-5">
					<button type="button" className={textLink} onClick={() => sendCode()}>
						{t("resend")}
					</button>
					<button type="button" className={textLink} onClick={() => goTo("code")}>
						{t("changeEmail")}
					</button>
				</div>
			</form>
		);
	} else if (step === "reset_sent") {
		body = (
			<div className="flex flex-col gap-3">
				<Notice tone="ok">{t("resetSent", { email: email.trim() })}</Notice>
				<button type="button" className={textLink} onClick={() => goTo("password")}>
					{t("back")}
				</button>
			</div>
		);
	} else if (step === "sso") {
		body = (
			<SsoForm
				error={formError}
				isBusy={isBusy}
				onSubmit={(domain) => void run(() => signInWithSso(domain, next))}
				onBack={() => goTo("password")}
			/>
		);
	} else {
		const isCode = step === "code";
		body = (
			<div className="flex flex-col gap-5">
				<Button
					size="l"
					isFullWidth
					isBusy={isBusy}
					onClick={() => void run(() => signInWithGoogle(next))}
					icon={<img src="/icons/google-g.png" alt="" width={20} height={20} />}>
					{t("google")}
				</Button>
				<div className="flex items-center gap-3 text-note text-ink-3">
					<span className="h-px flex-1 bg-line" />
					{t("or")}
					<span className="h-px flex-1 bg-line" />
				</div>
				<form noValidate className="flex flex-col gap-4" onSubmit={isCode ? sendCode : submitPassword}>
					{formError}
					{emailField}
					{!isCode && (
						<Field
							label={t("password")}
							error={errors.password}
							hint={isSignUp ? t("passwordHint") : undefined}
							aside={
								<label className="-my-1.5 flex min-h-tap items-center gap-1.5 text-note text-ink-2">
									<input
										type="checkbox"
										className="size-4 accent-cta"
										checked={isPasswordShown}
										onChange={(event) => setIsPasswordShown(event.target.checked)}
									/>
									{t("showPassword")}
								</label>
							}>
							<Input
								type={isPasswordShown ? "text" : "password"}
								name="password"
								autoComplete={isSignUp ? "new-password" : "current-password"}
								value={password}
								onChange={(event) => setPassword(event.target.value)}
							/>
						</Field>
					)}
					<Button type="submit" variant="primary" size="l" isFullWidth isBusy={isBusy}>
						{isCode ? t("sendCode") : isSignUp ? t("signUp") : t("signIn")}
					</Button>
				</form>
				<div className="flex flex-col items-start">
					<button type="button" className={textLink} onClick={() => goTo(isCode ? "password" : "code")}>
						{isCode ? t("usePassword") : t("useCode")}
					</button>
					{!isSignUp && (
						<>
							{!isCode && (
								<button
									type="button"
									className={textLink}
									onClick={() =>
										requireEmail() &&
										void run(
											() => sendPasswordReset(email.trim()),
											() => setStep("reset_sent"),
										)
									}>
									{t("forgot")}
								</button>
							)}
							<button type="button" className={textLink} onClick={() => goTo("sso")}>
								{t("sso")}
							</button>
						</>
					)}
				</div>
			</div>
		);
	}

	return (
		<AuthFrame
			title={isMounted && isSignUp ? t("signUpTitle") : t("signInTitle")}
			lead={isMounted && isSignUp ? t("signUpLead") : undefined}>
			{revokedNotice}
			{body}
			{env.isDevToolsEnabled && !hasSupabase && <DevTokenForm />}
			<div className="flex flex-col items-start border-t border-line pt-3">
				{hasSupabase && (
					<button type="button" className={textLink} onClick={switchMode}>
						{isMounted && isSignUp ? t("toSignIn") : t("toSignUp")}
					</button>
				)}
				<button type="button" className={textLink} onClick={() => goTo("device")}>
					{t("device")}
				</button>
				<LinkButton
					variant="quiet"
					to="/app/demo/ledger"
					className="-ml-4 text-link! hover-fine:underline hover-fine:underline-offset-4">
					{t("tryDemo")}
				</LinkButton>
			</div>
		</AuthFrame>
	);
}

function SsoForm({
	error,
	isBusy,
	onSubmit,
	onBack,
}: {
	error: ReactNode;
	isBusy: boolean;
	onSubmit: (domain: string) => void;
	onBack: () => void;
}) {
	const t = useT(authMessages);
	const [domain, setDomain] = useState("");
	return (
		<form
			className="flex flex-col gap-4"
			onSubmit={(event) => {
				event.preventDefault();
				onSubmit(domain.trim().replace(/^.*@/, ""));
			}}>
			{error}
			<Field label={t("ssoDomain")} hint={t("ssoHint")}>
				<Input
					name="domain"
					autoComplete="off"
					autoCapitalize="none"
					value={domain}
					onChange={(event) => setDomain(event.target.value)}
				/>
			</Field>
			<Button type="submit" variant="primary" size="l" isFullWidth isBusy={isBusy}>
				{t("sso")}
			</Button>
			<button type="button" className={textLink} onClick={onBack}>
				{t("back")}
			</button>
		</form>
	);
}

function DeviceForm({ onBack, onDone }: { onBack: () => void; onDone: () => void }) {
	const t = useT(authMessages);
	const failure = useT(failureMessages);
	const [code, setCode] = useState("");
	const [error, setError] = useState<string | null>(null);
	const [isBusy, setIsBusy] = useState(false);
	const submit = async (event: FormEvent) => {
		event.preventDefault();
		setIsBusy(true);
		try {
			await registerDevice(code);
			onDone();
		} catch (thrown) {
			const isUnreachable = isApiError(thrown) && ["offline", "server", "timeout"].includes(thrown.kind);
			setError(failure(isUnreachable ? "network" : "code_invalid"));
		} finally {
			setIsBusy(false);
		}
	};
	return (
		<AuthFrame title={t("deviceTitle")} lead={t("deviceBody")}>
			<form className="flex flex-col gap-4" onSubmit={(event) => void submit(event)}>
				<Field label={t("deviceCode")} error={error}>
					<Input
						name="device-code"
						autoComplete="off"
						autoCapitalize="characters"
						maxLength={9}
						value={code}
						onChange={(event) => {
							setCode(event.target.value.toUpperCase());
							setError(null);
						}}
					/>
				</Field>
				<Button type="submit" variant="primary" size="l" isFullWidth isBusy={isBusy}>
					{t("deviceRegister")}
				</Button>
				<p className="text-note text-ink-3">{t("deviceHomeScreen")}</p>
				<button type="button" className={textLink} onClick={onBack}>
					{t("back")}
				</button>
			</form>
		</AuthFrame>
	);
}

/** 認証の設定が無い手元の環境だけに出る。本番のビルドには含めない（env.isDevToolsEnabled） */
function DevTokenForm() {
	const t = useT(authMessages);
	const failure = useT(failureMessages);
	const [token, setToken] = useState("");
	const [error, setError] = useState<string | null>(null);
	return (
		<form
			className="flex flex-col gap-3"
			onSubmit={(event) => {
				event.preventDefault();
				const result = signInWithDevToken(token);
				setError(result.ok ? null : failure(result.reason));
			}}>
			<Field label={`${t("devTitle")} ${t("devToken")}`} error={error}>
				<Textarea name="dev-token" rows={3} value={token} onChange={(event) => setToken(event.target.value)} />
			</Field>
			<Button type="submit" isFullWidth>
				{t("devSignIn")}
			</Button>
		</form>
	);
}
