import type { LedgerState } from "@shared/domain/ledger/types";
import type {
	ChangesPage,
	LedgerChange,
	Mutation as SentMutation,
	MutationOutcome,
	Snapshot,
} from "@shared/contracts/ledger";
import type { LedgerCommand } from "@shared/domain/ledger/commands";
import type { LedgerReason, LedgerWarning } from "@shared/domain/ledger/reasons";

/**
 * #2197 端末とサーバーの間の約束（形は shared/contracts/ledger.ts が正）。
 *
 * 【設計】
 * - つながっているときも切れているときも、書き込みは必ずこの «列» を通る。別の道を作ると、
 *   切れたときだけ通る道が誰にも確かめられないまま残る
 * - 端末の写し（base）は書き換えない。«写し + まだ取り込まれていない操作» をいつも重ね直して見せる。
 *   だから、断られた操作は列から外すだけで画面が正しい姿に戻る
 */
export type { ChangesPage, LedgerChange, MutationOutcome, Snapshot };
/** 命令は台帳の型（書き換えない配列）で持つ。送る形の検査から出る型は、配列が書き換えられることになっている */
export type Mutation = Omit<SentMutation, "command"> & { command: LedgerCommand };

/** 台帳のサーバーへの口。本物（API）とお試し（端末の中）が同じ形を持つ */
export type LedgerTransport = {
	snapshot: (serviceDate: string, signal?: AbortSignal) => Promise<Snapshot>;
	changes: (since: number, signal?: AbortSignal) => Promise<ChangesPage>;
	/** approval は店長の許しの鍵。許した 1 件だけの束に付ける */
	send: (mutations: readonly Mutation[], approval?: string) => Promise<readonly MutationOutcome[]>;
	/** 台帳が別の所で変わったら呼ばれる。無くても動く（合図が無いときは一定の間隔で取りに行く） */
	onSignal?: (listener: () => void) => () => void;
};

export type QueueStatus = "queued" | "acked" | "rejected";
export type QueueItem = Mutation & {
	status: QueueStatus;
	outcome: MutationOutcome | null;
	/** 送れなかった操作を «見た» と押すまで残す */
	enqueuedMs: number;
	/** 店長が «この 1 回だけ» と許した鍵。送る中身に付いているので、ほかの操作と同じ束にしない */
	approval?: string;
};

export type SubmitResult =
	| { ok: true; mutationId: string; warnings: readonly LedgerWarning[] }
	| {
			ok: false;
			reason: LedgerReason | { code: "permission_denied" | "not_loaded"; details: object; canOverride: false };
	  };

/** 断られた理由。台帳の決まりによるものに、権限と読み込み前を加えたもの */
export type RefusalReason = Extract<SubmitResult, { ok: false }>["reason"];

/** 送る前の下見。after は «送ったらこうなる» 台帳（どの卓に入るか・だれが動くか） */
export type PreviewResult =
	| { ok: true; warnings: readonly LedgerWarning[]; after: LedgerState }
	| Extract<SubmitResult, { ok: false }>;

export type ConnectionStatus = "online" | "line_down" | "server_down";
export type SyncStatus = {
	connection: ConnectionStatus;
	/** いまの状態になった時刻 */
	sinceMs: number;
	/** 最後にサーバーと同じになった時刻 */
	syncedMs: number | null;
	/** まだ送っていない操作 */
	pendingCount: number;
	/** 送れなかった操作（人が見る必要がある） */
	rejectedCount: number;
	isSending: boolean;
	/** 端末に残せない（空き容量・プライベートブラウズ）。閉じると未送信が消える */
	isDiskFailing: boolean;
};
