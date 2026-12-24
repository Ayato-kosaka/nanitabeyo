import type { LedgerState } from "@shared/domain/ledger/types";
import type { Disk, DiskDay } from "../../../offline/disk";
import type { QueueItem } from "../../../offline/types";

/**
 * #2194 POS の画面の中で開いた台帳の保存先。
 *
 * 【設計】POS の端末に、お客様の情報も未送信の操作も残さない。画面を閉じると消えるので、
 * オフラインの間は変更そのものを受け付けない（EmbedFrame）。
 */
export function memoryDisk(): Disk {
	const days = new Map<string, DiskDay>();
	const queue = new Map<string, QueueItem>();
	const meta = new Map<string, unknown>();
	let deviceSeq = 0;
	const clear = () => {
		days.clear();
		queue.clear();
		meta.clear();
	};
	return {
		readDay: async (date) => days.get(date) ?? null,
		writeDay: async (state: LedgerState, savedMs) => void days.set(state.serviceDate, { state, savedMs }),
		savedDates: () => Promise.resolve([...days.keys()]) as ReturnType<Disk["savedDates"]>,
		deleteDays: (dates) => {
			for (const date of dates) days.delete(date);
			return Promise.resolve() as ReturnType<Disk["deleteDays"]>;
		},
		readQueue: async () => [...queue.values()].sort((a, b) => a.deviceSeq - b.deviceSeq),
		writeQueueItem: async (item) => void queue.set(item.mutationId, item),
		deleteQueueItems: (ids) => {
			for (const id of ids) queue.delete(id);
			return Promise.resolve() as ReturnType<Disk["deleteQueueItems"]>;
		},
		nextDeviceSeq: async () => ++deviceSeq,
		readMeta: async <T>(key: string) => (meta.get(key) as T | undefined) ?? null,
		writeMeta: (key, value) => {
			meta.set(key, value);
			return Promise.resolve(key) as ReturnType<Disk["writeMeta"]>;
		},
		readSecret: async <T>(key: string) => (meta.get(key) as T | undefined) ?? null,
		writeSecret: async (key, value) => void meta.set(key, value),
		redactAll: async () => clear(),
		close: clear,
		destroy: () => {
			clear();
			return Promise.resolve() as ReturnType<Disk["destroy"]>;
		},
	};
}
