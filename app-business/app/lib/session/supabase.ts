import type { SupabaseClient } from "@supabase/supabase-js";
import { env, hasSupabase } from "../env";

let client: Promise<SupabaseClient> | null = null;

/** ログインの部品は大きいので、要るときに読む（お試しと客のページでは読み込まない） */
export function supabase(): Promise<SupabaseClient> {
	if (!hasSupabase) return Promise.reject(new Error("SUPABASE_NOT_CONFIGURED"));
	client ??= import("@supabase/supabase-js").then(({ createClient }) =>
		createClient(env.supabaseUrl!, env.supabaseAnonKey!, {
			auth: {
				flowType: "pkce",
				// 一般向けと同じ端末で開いても混ざらないように、保存の名前を分ける
				storageKey: "nb-business-auth",
				persistSession: true,
				autoRefreshToken: true,
				detectSessionInUrl: false,
			},
		}),
	);
	return client;
}
