/**
 * #2194 店舗の新規登録と、二段階認証が要る画面を試すためのデータを用意する。使い方は ../README.md。
 *
 *   seed.sh trial
 *
 * - 未登録の架空の店舗 20 件: 店舗の検索 → 登録 → 本人確認 → 公開までを、最初から試す
 * - 未登録のログイン new-01@ 〜 new-10@example.com: 1 回の登録で 1 つ使う
 * - demo-owner@example.com: 見本の会社のもう 1 人のオーナー。二段階認証と電話 AI の試用に使う
 *
 * 【設計】owner@example.com に二段階認証を設定すると、同じログインを使う全員が 6 桁の番号を求められる。
 * 試すためのログインを分け、設定は再実行のたびに解除する。環境変数は logins.ts と同じ。
 */
import { VOICE_FEATURE } from "@shared/contracts/voice";
import { ADS_FEATURE } from "@shared/domain/ads/feature";
import { Client } from "pg";
import { ensureLogin, required } from "./auth";
import { ORGANIZATION_ID } from "./ids";

const AREAS =
	"青葉町 泉町 梅が丘 扇町 桂町 桜木町 栄町 新町 末広町 住吉町 大手町 千歳町 常盤町 中町 錦町 花園町 緑町 本町 港町 若葉町".split(
		" ",
	);
const two = (n: number) => String(n).padStart(2, "0");

async function main(): Promise<void> {
	const password = required("SEED_LOGIN_PASSWORD");
	if (password.length < 12) throw new Error("SEED_LOGIN_PASSWORD は 12 文字以上にしてください");
	const schema = process.env.SEED_DB_SCHEMA ?? "public";
	if (!/^[a-z_]+$/.test(schema)) throw new Error("SEED_DB_SCHEMA の形式が正しくありません");
	const url = new URL(required("SEED_DATABASE_URL"));
	const isLocal = url.hostname === "localhost" || url.hostname === "127.0.0.1";
	url.searchParams.delete("sslmode");
	const db = new Client({ connectionString: url.toString(), ssl: isLocal ? false : { rejectUnauthorized: false } });
	await db.connect();
	try {
		const { rowCount } = await db.query("SELECT 1 FROM business.organizations WHERE id = $1", [ORGANIZATION_ID]);
		if (!rowCount) throw new Error("見本の会社がありません。先に seed.sh store を実行してください");

		await db.query("BEGIN");
		await db.query(`SET LOCAL search_path = ${schema}, extensions, public`);
		for (const [i, area] of AREAS.entries()) {
			const n = i + 1;
			const { rows } = await db.query<{ id: string }>(
				`INSERT INTO restaurants (google_place_id, name, name_language_code, latitude, longitude, address)
				 VALUES ($1, $2, 'ja', $3, $4, $5)
				 ON CONFLICT (google_place_id) DO UPDATE SET name = EXCLUDED.name RETURNING id`,
				[
					`trial-store-${two(n)}`,
					`見本食堂 灯り ${area}店`,
					35.6 + n / 1000,
					139.6 + n / 1000,
					`東京都見本区${area} 0-0-0`,
				],
			);
			// 090-0000-91xx は使われていない番号
			await db.query(
				`INSERT INTO restaurant_links (restaurant_id, kind, value, source, fetched_at)
				 VALUES ($1, 'phone', $2, 'overture', now() - interval '30 days') ON CONFLICT DO NOTHING`,
				[rows[0].id, `+8190000091${two(n)}`],
			);
		}
		await db.query("COMMIT");
		const { rows } = await db.query<{ count: string }>(
			`SELECT count(*) FROM ${schema}.restaurants r WHERE google_place_id LIKE 'trial-store-%'
			   AND NOT EXISTS (SELECT 1 FROM business.stores s WHERE s.restaurant_id = r.id)`,
		);
		console.log(`未登録の架空の店舗: ${rows[0].count} 件（全 ${AREAS.length} 件）`);

		for (let n = 1; n <= 10; n++) {
			await ensureLogin({ email: `new-${two(n)}@example.com`, name: "見本 新規", password });
		}
		console.log("未登録のログイン: new-01@example.com 〜 new-10@example.com");

		const owner = await ensureLogin({ email: "demo-owner@example.com", name: "見本 五郎", password });
		await db.query("BEGIN");
		await db.query(
			`INSERT INTO business.members (organization_id, user_id, display_name, email)
			 VALUES ($1, $2, '見本 五郎', 'demo-owner@example.com')
			 ON CONFLICT (organization_id, user_id) DO UPDATE SET status = 'active'`,
			[ORGANIZATION_ID, owner.id],
		);
		await db.query(
			`INSERT INTO business.member_roles (member_id, role)
			 SELECT id, 'owner' FROM business.members m WHERE organization_id = $1 AND user_id = $2
			   AND NOT EXISTS (SELECT 1 FROM business.member_roles r WHERE r.member_id = m.id AND r.role = 'owner')`,
			[ORGANIZATION_ID, owner.id],
		);
		await db.query("DELETE FROM business.second_factors WHERE user_id = $1", [owner.id]);
		for (const flag of [VOICE_FEATURE, ADS_FEATURE]) {
			await db.query("INSERT INTO business.feature_flags (flag, user_id) VALUES ($1, $2) ON CONFLICT DO NOTHING", [
				flag,
				owner.id,
			]);
		}
		await db.query("COMMIT");
		console.log("オーナーのログイン: demo-owner@example.com（二段階認証は未設定に戻しました）");
	} finally {
		await db.end();
	}
}

main().catch((error: Error) => {
	console.error(`::error::${error.message.split("\n")[0]}`);
	process.exit(1);
});
