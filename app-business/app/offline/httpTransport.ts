import { apiFetch, storePath } from "../lib/api";
import type { ChangesPage, LedgerTransport, MutationOutcome, Snapshot } from "./types";

/** 本物のサーバー。口の形は types.ts */
export const httpTransport = (storeId: string): LedgerTransport => ({
	snapshot: (date, signal) => apiFetch<Snapshot>(storePath(storeId, "/snapshot"), { query: { date }, signal }),
	changes: (since, signal) => apiFetch<ChangesPage>(storePath(storeId, "/changes"), { query: { since }, signal }),
	send: async (mutations) => {
		const { results } = await apiFetch<{ results: MutationOutcome[] }>(storePath(storeId, "/mutations"), {
			method: "POST",
			body: { mutations },
		});
		return results;
	},
});
