/**
 * API の部品（Prisma・暗証番号のハッシュ）は、読み込んだ瞬間に環境変数を見る。必ずいちばん先に import する。
 *
 * | 環境変数 | 意味 |
 * | --- | --- |
 * | SEED_DATABASE_URL | 書き込む先 |
 * | SEED_TOKEN_SECRET | その環境の API に入っている BUSINESS_TOKEN_SECRET と同じ値。違うと暗証番号が通らない |
 * | SEED_DB_SCHEMA | 既存の表のスキーマ。Prisma Client を生成したときの名前と同じにする（手元は dev、開発用の DB は public） |
 * | SEED_MEDIA_BASE_URL | 任意。店舗が登録した写真の配信元。投稿の写真の URL に使う |
 *
 * 【設計】接続先を DATABASE_URL の名前で受け取らない。シェルに残っていた別の接続先へ書かないため。
 * 書いてよい相手かは scripts/dev-environment/target.sh が、ここへ来る前に確かめる。
 */
import "../../../api/test/integration/support/env";

const { SEED_DATABASE_URL, SEED_TOKEN_SECRET, SEED_DB_SCHEMA } = process.env;
if (!SEED_DATABASE_URL || !SEED_TOKEN_SECRET || !SEED_DB_SCHEMA) {
	throw new Error("SEED_DATABASE_URL・SEED_TOKEN_SECRET・SEED_DB_SCHEMA が要ります。seed.sh から起動してください");
}
process.env.DATABASE_URL = SEED_DATABASE_URL;
process.env.BUSINESS_TOKEN_SECRET = SEED_TOKEN_SECRET;
process.env.DB_SCHEMA = SEED_DB_SCHEMA;
