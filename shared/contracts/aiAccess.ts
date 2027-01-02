/**
 * #2281 AI サービスとの接続（同意・一覧・解除）の入出力。店舗管理画面だけが使う。
 *
 * AI サービス側の入口（`/mcp/business`・`/oauth/*`・`/.well-known/oauth-*`）は公開の仕様に従うため、ここには書かない。
 */
import { z } from "zod";
import { AI_SCOPES, type AiScope } from "../domain/aiAccess";
import { idSchema } from "./common";

/** 接続を要求している AI サービス。名称は相手の申告なので、`clientHost` と `redirectHost` を必ず併記する */
export type AiClient = {
	name: string;
	/** 相手が自分の情報を公開しているドメイン。公開していない相手（その場で登録した相手）は null */
	host: string | null;
	/** 提供元のドメインを当社が確認しているサービス */
	isVerified: boolean;
};

export const aiRequestIdSchema = z.string().regex(/^nbr_[A-Za-z0-9_-]{43}$/);

/** `GET /v1/business/me/ai-requests/:requestId`。同意の画面に表示する内容 */
export type AiAccessRequest = {
	client: AiClient;
	/** 同意した後に戻る先 */
	redirectHost: string;
	/** 戻り先がこの端末の中のプログラム（ブラウザのサービスではない） */
	isLocalRedirect: boolean;
	requestedScopes: readonly AiScope[];
	expiresMs: number;
	/** AI サービスを接続する権限（ai_connection:create）を持つ店舗 */
	stores: readonly { id: string; name: string; organizationId: string; organizationName: string }[];
};

/** `POST /v1/business/me/ai-requests/:requestId/answer` */
export const aiAnswerInput = z.discriminatedUnion("accept", [
	z.object({
		accept: z.literal(true),
		storeIds: z.array(idSchema).min(1).max(100),
		scopes: z.array(z.enum(AI_SCOPES)).min(1),
	}),
	z.object({ accept: z.literal(false) }),
]);
export type AiAnswerInput = z.input<typeof aiAnswerInput>;
/** この URL へ移動すると、AI サービスの画面に戻る */
export type AiAnswer = { redirectTo: string };

/** 接続 1 件 */
export type AiConnection = {
	id: string;
	client: AiClient;
	memberName: string;
	/** ログイン中の本人の接続か */
	isMine: boolean;
	scopes: readonly AiScope[];
	/** この店舗のほかに操作できる店舗数。解除すると、ほかの店舗でも使えなくなる */
	otherStoreCount: number;
	createdMs: number;
	lastUsedMs: number | null;
	expiresMs: number;
};
/**
 * `GET /v1/business/stores/:storeId/ai-connections`。
 * 本人の接続は全員に、ほかの人の接続は ai_connection:manage を持つ人にだけ返す
 */
export type AiConnections = {
	/** AI サービスに登録する URL。この環境で提供していなければ null */
	endpoint: { business: string; guest: string } | null;
	items: readonly AiConnection[];
};
