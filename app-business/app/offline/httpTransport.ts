import { apiFetch, storePath } from "../lib/api";
import { listenToLedger } from "./ledgerSignal";
import type { ChangesPage, LedgerTransport, MutationOutcome, Snapshot } from "./types";

export const mutationsPath = (storeId: string) => storePath(storeId, "/mutations");

/** 本物のサーバー。口の形は types.ts */
export const httpTransport = (storeId: string): LedgerTransport => ({
	snapshot: (date, signal) => apiFetch<Snapshot>(storePath(storeId, "/snapshot"), { query: { date }, signal }),
	changes: (since, signal) => apiFetch<ChangesPage>(storePath(storeId, "/changes"), { query: { since }, signal }),
	send: async (mutations, approval) => {
		const { results } = await apiFetch<{ results: MutationOutcome[] }>(mutationsPath(storeId), {
			method: "POST",
			body: { mutations },
			headers: approval ? { "x-step-up": approval } : undefined,
		});
		return results;
	},
	onSignal: (listener) => listenToLedger(storeId, listener),
});
