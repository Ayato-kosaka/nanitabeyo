/** Supabase のログイン。どのプロジェクトのログインを触るかを、DB の接続先と同じ基準で確かめる */
export const required = (name: string): string => {
	const value = process.env[name];
	if (!value) throw new Error(`環境変数 ${name} が要ります`);
	return value;
};

function supabaseUrl(): string {
	const url = new URL(required("SUPABASE_URL"));
	const { SUPABASE_PROJECT_REF: expected, SUPABASE_PROJECT_REF_PRODUCTION: production } = process.env;
	const isLocal = ["localhost", "127.0.0.1"].includes(url.hostname);
	const ref = /^([a-z0-9]+)\.supabase\.co$/.exec(url.hostname)?.[1];
	if (!isLocal && (!ref || ref !== expected || !production || ref === production)) {
		throw new Error(`SUPABASE_URL が開発用のプロジェクトではありません: ${url.hostname}`);
	}
	return url.origin;
}

export type AuthUser = { id: string; email: string };
type AuthError = { code?: string; error_code?: string; msg?: string; message?: string };

async function request<T>(
	path: string,
	key: string,
	init: RequestInit = {},
): Promise<{ status: number; body: T & AuthError }> {
	const response = await fetch(`${supabaseUrl()}/auth/v1${path}`, {
		...init,
		headers: { apikey: key, authorization: `Bearer ${key}`, "content-type": "application/json" },
	});
	const text = await response.text();
	return { status: response.status, body: (text ? JSON.parse(text) : {}) as T & AuthError };
}
/** メールアドレスを含むことがあるので、返事の全文は出さない */
const failure = (what: string, { status, body }: { status: number; body: AuthError }) =>
	new Error(`${what}: ${status} ${body.error_code ?? body.code ?? ""}`);

async function findByEmail(email: string, key: string): Promise<AuthUser | null> {
	for (let page = 1; ; page++) {
		const reply = await request<{ users: AuthUser[] }>(`/admin/users?page=${page}&per_page=200`, key);
		if (reply.status !== 200) throw failure("ログインの一覧を読めません", reply);
		const found = reply.body.users.find((user) => user.email?.toLowerCase() === email.toLowerCase());
		if (found) return found;
		if (reply.body.users.length < 200) return null;
	}
}

/**
 * ログインを作る。もうあれば、パスワードだけを合わせる（id は変えない）。
 * パスワードを渡さなければ、既にあるログインには何もしない。
 */
export async function ensureLogin(input: {
	id?: string;
	email: string;
	name: string;
	password: string | null;
}): Promise<{ id: string; isNew: boolean }> {
	const key = required("SUPABASE_SERVICE_ROLE_KEY");
	const { id, email, name, password } = input;
	const existing = await findByEmail(email, key);
	if (existing) {
		if (password) {
			const updated = await request<AuthUser>(`/admin/users/${existing.id}`, key, {
				method: "PUT",
				body: JSON.stringify({ password, email_confirm: true }),
			});
			if (updated.status !== 200) throw failure("パスワードを合わせられません", updated);
		}
		return { id: existing.id, isNew: false };
	}
	const created = await request<AuthUser>("/admin/users", key, {
		method: "POST",
		body: JSON.stringify({
			...(id && { id }),
			email,
			...(password && { password }),
			email_confirm: true,
			user_metadata: { full_name: name },
		}),
	});
	if (created.status !== 200) throw failure("ログインを作れません", created);
	return { id: created.body.id, isNew: true };
}

export async function signIn(email: string, password: string): Promise<string> {
	const reply = await request<{ access_token: string }>("/token?grant_type=password", required("SUPABASE_ANON_KEY"), {
		method: "POST",
		body: JSON.stringify({ email, password }),
	});
	if (reply.status !== 200) throw failure("ログインできません", reply);
	return reply.body.access_token;
}
