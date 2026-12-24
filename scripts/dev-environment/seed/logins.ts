/**
 * #2194 見本の会社に入れるログインを作る。使い方は ../README.md。
 *
 *   seed.sh logins [--feature <機能名>]…
 *
 * | 環境変数 | 意味 |
 * | --- | --- |
 * | SEED_DATABASE_URL | 書き込む先の DB |
 * | SUPABASE_URL / SUPABASE_SERVICE_ROLE_KEY | ログインを作るプロジェクト |
 * | SEED_LOGIN_PASSWORD | 役割ごとの見本のログイン 4 つに共通のパスワード（12 文字以上） |
 * | OWNER_EMAIL | オーナーのメールアドレス。省くと、見本のログインだけを作る |
 * | OWNER_PASSWORD | オーナーのパスワード（12 文字以上）。省くと、Google かメールの 6 桁の番号で入る |
 *
 * 【設計】
 * - オーナーのメールアドレスとパスワードは、どこにも出力しない（workflow の記録は公開される）。
 *   引数でも受け取らない。引数は workflow の実行の一覧に残る。
 * - オーナーのログインは、会社のオーナーと当社の運営（admin）を兼ねる。運営の画面は二段階認証が要る。
 */
import { parseArgs } from "node:util";
import { Client } from "pg";
import { ensureLogin, required } from "./auth";
import { MEMBERS, ORGANIZATION_ID } from "./ids";

const { values: args } = parseArgs({ options: { feature: { type: "string", multiple: true, default: [] } } });
const passwordOf = (name: string): string => {
	const value = required(name);
	if (value.length < 12) throw new Error(`${name} は 12 文字以上にしてください`);
	return value;
};

async function main(): Promise<void> {
	const password = passwordOf("SEED_LOGIN_PASSWORD");
	const ownerEmail = process.env.OWNER_EMAIL?.trim();
	const ownerPassword = process.env.OWNER_PASSWORD ? passwordOf("OWNER_PASSWORD") : null;
	const url = new URL(required("SEED_DATABASE_URL"));
	const isLocal = url.hostname === "localhost" || url.hostname === "127.0.0.1";
	url.searchParams.delete("sslmode");
	const db = new Client({ connectionString: url.toString(), ssl: isLocal ? false : { rejectUnauthorized: false } });
	await db.connect();
	try {
		const { rowCount } = await db.query("SELECT 1 FROM business.organizations WHERE id = $1", [ORGANIZATION_ID]);
		if (!rowCount) throw new Error("見本の会社がありません。先に seed.sh store を実行してください");

		for (const { id, userId, role, name, email } of MEMBERS) {
			const login = await ensureLogin({ id: userId, email, name, password });
			await db.query("UPDATE business.members SET user_id = $2 WHERE id = $1 AND user_id <> $2", [id, login.id]);
			console.log(`${login.isNew ? "作成しました" : "作成済みです"}: ${email}（${role}）`);
		}
		if (!ownerEmail) return;

		const owner = await ensureLogin({ email: ownerEmail, name: "オーナー", password: ownerPassword });
		await db.query("BEGIN");
		await db.query(
			`INSERT INTO business.members (organization_id, user_id, display_name, email) VALUES ($1, $2, 'オーナー', $3)
			 ON CONFLICT (organization_id, user_id) DO UPDATE SET status = 'active'`,
			[ORGANIZATION_ID, owner.id, ownerEmail],
		);
		await db.query(
			`INSERT INTO business.member_roles (member_id, role)
			 SELECT id, 'owner' FROM business.members m WHERE organization_id = $1 AND user_id = $2
			   AND NOT EXISTS (SELECT 1 FROM business.member_roles r WHERE r.member_id = m.id AND r.role = 'owner')`,
			[ORGANIZATION_ID, owner.id],
		);
		await db.query(
			"INSERT INTO business.operators (user_id, role) VALUES ($1, 'admin') ON CONFLICT (user_id) DO UPDATE SET role = 'admin'",
			[owner.id],
		);
		for (const flag of args.feature) {
			await db.query("INSERT INTO business.feature_flags (flag, user_id) VALUES ($1, $2) ON CONFLICT DO NOTHING", [
				flag,
				owner.id,
			]);
		}
		await db.query("COMMIT");
		console.log(
			`${owner.isNew ? "作成しました" : "作成済みです"}: オーナーのログイン（会社のオーナー・運営${args.feature.map((flag) => `・${flag}`).join("")}）`,
		);
	} finally {
		await db.end();
	}
}

main().catch((error: Error) => {
	console.error(`::error::${error.message.split("\n")[0]}`);
	process.exit(1);
});
