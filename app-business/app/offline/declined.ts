import type { DeclinedRecord, RecordDeclinedInput } from "@shared/contracts/booking";
import { apiFetch, storePath } from "../lib/api";

/**
 * #2303 お断りの記録を書き込む先。
 *
 * 【設計】台帳の操作の列（ledgerStore）には入れない。お断りは台帳の行を変えず、理由はサーバーがその時点の台帳から
 * 決めるため、通信が切れている間に受けた記録を後から送ると、理由が変わってしまう。
 * 同じ id の記録は上書きになるので、届いたか分からないときは同じ内容で送り直してよい。
 */
export type DeclinedPort = {
	record: (input: RecordDeclinedInput) => Promise<DeclinedRecord>;
	/** 記録が無い id でも成功する */
	cancel: (id: string) => Promise<void>;
};

export const httpDeclined = (storeId: string): DeclinedPort => {
	const path = storePath(storeId, "/declined-requests");
	return {
		record: (input) => apiFetch<DeclinedRecord>(path, { method: "POST", body: input }),
		cancel: (id) => apiFetch<void>(`${path}/${id}`, { method: "DELETE" }),
	};
};
