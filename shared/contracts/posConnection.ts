/**
 * #2194 POS 連携の、店舗側の設定（`/v1/business/stores/:storeId/pos-connection`）と、
 * POS の画面の中で開いた台帳（`/v1/partner/embed`）の入出力。社外に公開する API は partner.ts。
 */
import { z } from "zod";
import { PARTNER_SCOPES, type PartnerScope } from "../domain/partnerScopes";
import type { EmbedView } from "./partner";
import type { StoreSummary } from "./identity";

// ---- 店舗の設定 ----

export type PosKey = {
	id: string;
	name: string;
	/** 画面に出してよい、先頭の数文字 */
	prefix: string;
	environment: "test" | "live";
	scopes: readonly PartnerScope[];
	createdMs: number;
	lastUsedMs: number | null;
};
export type PosTableMapping = {
	id: string;
	posTableId: string;
	posName: string | null;
	tableId: string | null;
	mappedBy: "auto" | "manual";
};
/** 直近の通知の結果 */
export type PosDelivery = {
	id: string;
	kind: "reservation" | "tables" | "ping" | "connection";
	status: "pending" | "sent" | "failed";
	attempts: number;
	statusCode: number | null;
	error: string | null;
	createdMs: number;
	sentMs: number | null;
	nextAttemptMs: number | null;
};
export type PosConnection = {
	id: string;
	name: string;
	/** test は練習用の店舗。本物の営業には使わない */
	environment: "test" | "live";
	status: "active" | "paused" | "error";
	createdMs: number;
	/** POS から最後に呼び出された時刻 */
	lastCalledMs: number | null;
	/** 通知が最後に届いた・届かなかった時刻 */
	lastDeliveredMs: number | null;
	lastFailedMs: number | null;
	lastError: string | null;
	webhookUrl: string | null;
	embedOrigins: readonly string[];
	showsGuestName: boolean;
	keys: readonly PosKey[];
	mappings: readonly PosTableMapping[];
	openTickets: number;
	/** 店舗の確認が必要な伝票 */
	needsReview: number;
	deliveries: readonly PosDelivery[];
};
/** `GET .../pos-connection` */
export type PosConnectionOverview = {
	connection: PosConnection | null;
	tables: readonly { id: string; name: string; area: string | null }[];
	/** 会計済みのあと、自動で退店にするまでの分。null は自動にしない */
	autoLeaveMinutes: number | null;
};

const httpsUrl = z
	.string()
	.trim()
	.max(500)
	.url()
	.refine((value) => {
		const url = new URL(value);
		// 手元で動かす模擬の POS だけ、http を許す
		return url.protocol === "https:" || (url.protocol === "http:" && ["localhost", "127.0.0.1"].includes(url.hostname));
	}, "https_required");
/** `https://pos.example.com` の形。パスは持たない */
const origin = httpsUrl.refine((value) => new URL(value).origin === value, "origin_only");

export const connectPosInput = z.object({ name: z.string().trim().min(1).max(50) });
export type ConnectPosInput = z.output<typeof connectPosInput>;
export const updatePosInput = z
	.object({
		name: z.string().trim().min(1).max(50),
		status: z.enum(["active", "paused"]),
		webhookUrl: httpsUrl.nullable(),
		embedOrigins: z.array(origin).max(10),
		showsGuestName: z.boolean(),
	})
	.partial();
export type UpdatePosInput = z.output<typeof updatePosInput>;
export const issuePosKeyInput = z.object({
	name: z.string().trim().min(1).max(50),
	scopes: z.array(z.enum(PARTNER_SCOPES)).min(1),
});
export type IssuePosKeyInput = z.output<typeof issuePosKeyInput>;
/** 接続キーは、発行した直後の 1 回だけ返る */
export type IssuedPosKey = { key: PosKey; secret: string };
/** 通知の署名の確認に使う値 */
export type PosWebhookSecret = { secret: string };
export const mapPosTableInput = z.object({ tableId: z.string().uuid().nullable() });
export type MapPosTableInput = z.output<typeof mapPosTableInput>;

// ---- POS の画面の中で開いた台帳 ----

export const embedExchangeInput = z.object({
	launch: z.string().min(10).max(200),
	/** この画面を埋め込んでいる親のサイト。埋め込みでなければ null */
	parentOrigin: z.string().max(300).nullable(),
});
export type EmbedExchangeInput = z.output<typeof embedExchangeInput>;
/** 予約の登録で最初に入れておく値・最初に開くもの */
export type EmbedContext = {
	reservationId?: string;
	guestId?: string;
	tableIds?: readonly string[];
	partySize?: number;
	phone?: string;
	startMs?: number;
};
export type EmbedSession = {
	/** この画面のメモリーにだけ置く。端末に保存しない */
	token: string;
	expiresMs: number;
	view: EmbedView;
	/** 最初に開く画面 */
	path: string;
	context: EmbedContext;
	store: StoreSummary;
	staffName: string | null;
	posName: string;
	host: "iframe" | "webview";
	/** 親の画面とのやり取りを許すサイト */
	parentOrigin: string | null;
};
export type EmbedRenewed = { expiresMs: number };
