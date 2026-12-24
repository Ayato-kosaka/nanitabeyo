import { env } from "../env";

/**
 * #2197 Supabase の設定が無い手元で入るための鍵。手元の SUPABASE_JWT_SECRET で署名したものを貼る。
 * 本番のビルドでは env.isDevToolsEnabled が偽になり、この口は出ない・読まない。
 */
const STORAGE_KEY = "nb-business-dev-token";

export type TokenClaims = { sub: string; email?: string; exp?: number; aal?: string; is_anonymous?: boolean };

export function decodeClaims(token: string): TokenClaims | null {
	const part = token.split(".")[1];
	if (!part) return null;
	try {
		const base64 = part.replace(/-/g, "+").replace(/_/g, "/");
		const bytes = Uint8Array.from(atob(base64), (c) => c.charCodeAt(0));
		const claims = JSON.parse(new TextDecoder().decode(bytes)) as TokenClaims;
		return typeof claims.sub === "string" ? claims : null;
	} catch {
		return null;
	}
}

export const isExpired = (claims: TokenClaims, nowMs = Date.now()) =>
	claims.exp !== undefined && claims.exp * 1000 <= nowMs;

export function readDevToken(): string | null {
	if (!env.isDevToolsEnabled) return null;
	try {
		return localStorage.getItem(STORAGE_KEY);
	} catch {
		return null;
	}
}

export function writeDevToken(token: string | null): void {
	if (!env.isDevToolsEnabled) return;
	if (token === null) localStorage.removeItem(STORAGE_KEY);
	else localStorage.setItem(STORAGE_KEY, token);
}
