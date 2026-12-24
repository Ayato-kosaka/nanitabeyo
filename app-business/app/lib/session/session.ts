import type { AuthError, Session } from "@supabase/supabase-js";
import { ApiError, connectAuth } from "../api";
import { hasSupabase } from "../env";
import { createExternalStore, useExternalStore } from "../externalStore";
import { logException } from "../log";
import { decodeClaims, isExpired, readDevToken, writeDevToken } from "./devToken";
import {
	claimDevice,
	deviceHeaders,
	readDevice,
	setStaffSession as writeStaffSession,
	writeDevice,
	type DeviceCredential,
} from "./device";
import { requestSecondFactor } from "./secondFactor";
import { requestStepUp } from "./stepUp";
import { supabase } from "./supabase";

/**
 * #2197 «誰がログインしているか»。何をしてよいかは持たない（店の権限は store/access.ts）。
 *
 * 【設計】
 * - 切断中に鍵の更新が失敗しても signed_in のまま。needsReauth を立てて «入り直してください» と出すだけ
 * - 店向けは匿名でログインしない。匿名の鍵が来たらログアウトとして扱う
 */
export type SessionState =
	| { status: "loading" }
	/** wasRevoked: 管理者（または本人がほかの端末から）が、この端末のログインを止めた */
	| { status: "signed_out"; wasRevoked?: boolean }
	| {
			status: "signed_in";
			userId: string;
			email: string | null;
			/** device = 店に置く共用の端末。userId は端末の ID になる */
			via: "supabase" | "dev" | "device";
			/** 鍵の期限が切れて更新できなかった。台帳の控えは見せ続ける */
			needsReauth: boolean;
	  };

const store = createExternalStore<SessionState>({ status: "loading" });
export const useSession = () => useExternalStore(store);
export const getSessionState = store.get;

let devToken: string | null = null;
const bearer = (token: string | null | undefined) => (token ? { authorization: `Bearer ${token}` } : null);

const isNetworkFailure = (error: unknown) =>
	(error as AuthError | null)?.name === "AuthRetryableFetchError" || error instanceof TypeError;

const networkError = () => new ApiError({ kind: navigator.onLine ? "server" : "offline", code: "AUTH_NETWORK" });

function applySession(session: Session | null): void {
	const claims = session ? decodeClaims(session.access_token) : null;
	if (!session || session.user.is_anonymous || claims?.is_anonymous) {
		// ログアウトの知らせは signOut より後にも届く。止められたことを上書きしない
		store.set((prev) => (prev.status === "signed_out" ? prev : { status: "signed_out" }));
		return;
	}
	store.set({
		status: "signed_in",
		userId: session.user.id,
		email: session.user.email ?? null,
		via: "supabase",
		needsReauth: false,
	});
}

function applyDevToken(token: string | null): void {
	const claims = token ? decodeClaims(token) : null;
	if (!token || !claims) {
		devToken = null;
		store.set({ status: "signed_out" });
		return;
	}
	devToken = token;
	store.set({
		status: "signed_in",
		userId: claims.sub,
		email: claims.email ?? null,
		via: "dev",
		needsReauth: isExpired(claims),
	});
}

const staffPinNeeded = createExternalStore(false);
/** 溜めた操作を送るのに、もう一度番号が要る（切れている間に交代した・12 時間たった） */
export const useIsStaffPinNeeded = () => useExternalStore(staffPinNeeded);
/** 操作者の鍵。画面を読み直すと消え、もう一度番号を打つ */
export function setStaffSession(token: string | null): void {
	writeStaffSession(token);
	if (token) staffPinNeeded.set(false);
}

let device: DeviceCredential | null = null;
function applyDevice(credential: DeviceCredential): void {
	device = credential;
	store.set({ status: "signed_in", userId: credential.deviceId, email: null, via: "device", needsReauth: false });
}

let started = false;
/** 画面が動き出したときに 1 回だけ呼ぶ（root.tsx） */
export function startSession(): void {
	if (started) return;
	started = true;

	connectAuth({
		getHeaders: async () => {
			if (device) {
				// 別のタブが鍵を入れ替えていることがある
				device = readDevice() ?? device;
				return deviceHeaders(device);
			}
			if (!hasSupabase) return bearer(devToken);
			const client = await supabase();
			const { data, error } = await client.auth.getSession();
			if (error && isNetworkFailure(error)) throw networkError();
			return bearer(data.session?.access_token);
		},
		refreshHeaders: async () => {
			if (device || !hasSupabase) return null;
			const client = await supabase();
			const { data, error } = await client.auth.refreshSession();
			if (error && isNetworkFailure(error)) throw networkError();
			return bearer(data.session?.access_token);
		},
		onUnauthorized: (code) => {
			// 端末のログインは生きていて、操作した人だけが切れている
			if (code === "STAFF_PIN_REQUIRED") {
				staffPinNeeded.set(true);
				return;
			}
			if (code === "DEVICE_REVOKED" || code === "BUSINESS_SESSION_REVOKED") {
				void signOut({ isRevoked: true });
				return;
			}
			store.set((prev) => (prev.status === "signed_in" ? { ...prev, needsReauth: true } : prev));
		},
		onSecondFactor: requestSecondFactor,
		onStepUp: requestStepUp,
	});

	const registered = readDevice();
	if (registered) {
		applyDevice(registered);
		return;
	}
	if (!hasSupabase) {
		applyDevToken(readDevToken());
		return;
	}
	void (async () => {
		const client = await supabase();
		client.auth.onAuthStateChange((event, session) => {
			// この中で auth.* を待つと、部品の内側の鍵を取り合って固まる。外へ出してから呼ぶ
			setTimeout(() => {
				if (event === "SIGNED_OUT" && store.get().status === "signed_in" && !navigator.onLine) return;
				applySession(session);
			}, 0);
		});
		const { data, error } = await client.auth.getSession();
		if (error && isNetworkFailure(error)) {
			// 切断中に開いた。最後に入っていた人のまま、控えを見せる
			const saved = readSavedUser();
			store.set(
				saved ? { status: "signed_in", ...saved, via: "supabase", needsReauth: false } : { status: "signed_out" },
			);
			return;
		}
		applySession(data.session);
	})();
}

const LAST_USER_KEY = "nb-business-last-user";
type SavedUser = { userId: string; email: string | null };
function readSavedUser(): SavedUser | null {
	try {
		return JSON.parse(localStorage.getItem(LAST_USER_KEY) ?? "null") as SavedUser | null;
	} catch {
		return null;
	}
}
store.subscribe(() => {
	const state = store.get();
	try {
		if (state.status === "signed_in" && state.via === "supabase") {
			localStorage.setItem(LAST_USER_KEY, JSON.stringify({ userId: state.userId, email: state.email }));
		} else if (state.status === "signed_out") {
			localStorage.removeItem(LAST_USER_KEY);
		}
	} catch {
		// 保存できない端末では、切断中に開き直すとログインを求める
	}
});

// ---- ログインの操作 ----

export type SignInFailure =
	| "invalid_credentials"
	| "email_not_confirmed"
	| "weak_password"
	| "code_invalid"
	| "rate_limited"
	| "sso_not_found"
	| "network"
	| "unknown";
export type SignInResult = { ok: true } | { ok: false; reason: SignInFailure };

function toFailure(error: AuthError): SignInResult {
	if (isNetworkFailure(error)) return { ok: false, reason: "network" };
	const reasons: Record<string, SignInFailure> = {
		invalid_credentials: "invalid_credentials",
		email_not_confirmed: "email_not_confirmed",
		weak_password: "weak_password",
		same_password: "weak_password",
		otp_expired: "code_invalid",
		over_request_rate_limit: "rate_limited",
		over_email_send_rate_limit: "rate_limited",
		sso_provider_not_found: "sso_not_found",
	};
	return { ok: false, reason: reasons[error.code ?? ""] ?? (error.status === 429 ? "rate_limited" : "unknown") };
}
const settle = (error: AuthError | null): SignInResult => (error ? toFailure(error) : { ok: true });

const callbackUrl = (next: string) => `${location.origin}/auth/callback?next=${encodeURIComponent(next)}`;

export async function signInWithGoogle(next: string): Promise<SignInResult> {
	const client = await supabase();
	const { error } = await client.auth.signInWithOAuth({
		provider: "google",
		options: { redirectTo: callbackUrl(next) },
	});
	return settle(error);
}
export async function signInWithPassword(email: string, password: string): Promise<SignInResult> {
	const client = await supabase();
	return settle((await client.auth.signInWithPassword({ email, password })).error);
}
export async function signUpWithPassword(email: string, password: string, next: string): Promise<SignInResult> {
	const client = await supabase();
	return settle((await client.auth.signUp({ email, password, options: { emailRedirectTo: callbackUrl(next) } })).error);
}
/**
 * メールに 6 桁を送る。リンクではなく数字を主にする（会社のメールの検査がリンクを先に開いて使い切る）。
 * 未登録のメールかどうかを外から確かめられないように、ログインでは «登録が無い» も成功として返す。
 */
export async function sendEmailCode(email: string, isSignUp: boolean): Promise<SignInResult> {
	const client = await supabase();
	const { error } = await client.auth.signInWithOtp({ email, options: { shouldCreateUser: isSignUp } });
	if (!isSignUp && error?.code === "otp_disabled") return { ok: true };
	return settle(error);
}
export async function verifyEmailCode(email: string, token: string): Promise<SignInResult> {
	const client = await supabase();
	return settle((await client.auth.verifyOtp({ email, token, type: "email" })).error);
}
export async function signInWithSso(domain: string, next: string): Promise<SignInResult> {
	const client = await supabase();
	const { error } = await client.auth.signInWithSSO({ domain, options: { redirectTo: callbackUrl(next) } });
	return settle(error);
}
export async function sendPasswordReset(email: string): Promise<SignInResult> {
	const client = await supabase();
	return settle(
		(await client.auth.resetPasswordForEmail(email, { redirectTo: callbackUrl("/account/password") })).error,
	);
}
export async function updatePassword(password: string): Promise<SignInResult> {
	const client = await supabase();
	return settle((await client.auth.updateUser({ password })).error);
}
/** 外のログイン・メールのリンクから戻ったとき */
export async function exchangeCode(code: string): Promise<SignInResult> {
	const client = await supabase();
	return settle((await client.auth.exchangeCodeForSession(code)).error);
}

// ---- 共用の端末 ----

export async function registerDevice(code: string): Promise<DeviceCredential> {
	const credential = await claimDevice(code);
	writeDevice(credential);
	applyDevice(credential);
	return credential;
}

/** 端末の鍵は 1 日ごとに入れ替わる。受け取ったらすぐ保存する（旧い鍵を 24 時間より後に使うと、端末ごと止まる） */
export function replaceDeviceKey(key: string): void {
	if (!device) return;
	device = { ...device, key };
	writeDevice(device);
}

// ---- 手元の鍵 ----

export function signInWithDevToken(token: string): SignInResult {
	const claims = decodeClaims(token.trim());
	if (!claims || isExpired(claims)) return { ok: false, reason: "invalid_credentials" };
	writeDevToken(token.trim());
	applyDevToken(token.trim());
	return { ok: true };
}

/** isRevoked: 止められたログイン。もう送れないので、未送信の操作も残さない */
type SignOutHook = (options: { isRevoked: boolean }) => Promise<void> | void;
const signOutHooks = new Set<SignOutHook>();
/** ログアウトの前に片付けるもの（端末の中の控え）を登録する */
export function onBeforeSignOut(hook: SignOutHook): () => void {
	signOutHooks.add(hook);
	return () => signOutHooks.delete(hook);
}

let leaving: Promise<void> | null = null;
/** 止められたときは、送信中の要求がそろって 401 になる。片付けは 1 回だけ流す */
export function signOut({ isRevoked = false } = {}): Promise<void> {
	leaving ??= leave(isRevoked).finally(() => {
		leaving = null;
	});
	return leaving;
}
async function leave(isRevoked: boolean): Promise<void> {
	// あとから開いたものを先に閉じる。1 つ片付けられなくても、ログアウトは止めない
	for (const hook of [...signOutHooks].reverse()) {
		try {
			await hook({ isRevoked });
		} catch (error) {
			logException(error, "sign_out");
		}
	}
	devToken = null;
	setStaffSession(null);
	if (device) {
		device = null;
		writeDevice(null);
	} else if (hasSupabase) {
		const client = await supabase();
		// 端末の鍵だけを捨てる。ほかの店の端末まで一緒にログアウトさせない
		await client.auth.signOut({ scope: "local" });
	} else {
		writeDevToken(null);
	}
	store.set({ status: "signed_out", wasRevoked: isRevoked });
}
