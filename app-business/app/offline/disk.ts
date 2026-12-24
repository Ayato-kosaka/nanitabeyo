import Dexie, { type EntityTable, type Table } from "dexie";
import type { LedgerState } from "@shared/domain/ledger/types";
import { createKey, open, seal, type Sealed } from "./crypto";
import type { MutationOutcome, Mutation, QueueItem, QueueStatus } from "./types";

const PREFIX = "nb-ledger:";
/** 送っていない申し送り（offline/notes.ts） */
export const UNSENT_NOTES = "notes:queue";
const databaseName = (ownerId: string, storeId: string) => `${PREFIX}${ownerId}:${storeId}`;

type DayRow = { serviceDate: string; seq: number; savedMs: number; body: Sealed };
type QueueRow = {
	mutationId: string;
	deviceSeq: number;
	status: QueueStatus;
	enqueuedMs: number;
	outcome: MutationOutcome | null;
	body: Sealed;
};
type MetaRow = { key: string; value: unknown };

// 索引に unique（&）を使わない。Safari の IndexedDB は、一意の索引と古い行の掃除が重なると壊れることがある
class LedgerDatabase extends Dexie {
	days!: EntityTable<DayRow, "serviceDate">;
	queue!: EntityTable<QueueRow, "mutationId">;
	meta!: EntityTable<MetaRow, "key">;
	keys!: Table<{ id: string; key: CryptoKey }, string>;
	constructor(name: string) {
		super(name);
		this.version(1).stores({ days: "serviceDate", queue: "mutationId, deviceSeq", meta: "key", keys: "id" });
	}
}

/** 顧客に当たる項目を落とす。店の人が何日も前に開いた日の名前を、端末に残し続けない */
export function redactState(state: LedgerState): LedgerState {
	const reservations = Object.fromEntries(
		Object.entries(state.reservations).map(([id, row]) => [
			id,
			{
				...row,
				guestName: null,
				guestPhoneE164: null,
				guestEmail: null,
				guestRequest: null,
				staffNote: null,
				allergies: [],
				occasion: null,
				answers: {},
			},
		]),
	);
	const waitlist = Object.fromEntries(
		Object.entries(state.waitlist).map(([id, row]) => [
			id,
			{ ...row, guestName: "", guestPhoneE164: null, guestEmail: null },
		]),
	);
	return { ...state, reservations, waitlist };
}

export type DiskDay = { state: LedgerState; savedMs: number };

/** 端末の中の控え。画面と ledgerStore 以外から触らない */
export class LedgerDisk {
	private readonly database: LedgerDatabase;
	private key: CryptoKey | null = null;

	constructor(ownerId: string, storeId: string) {
		this.database = new LedgerDatabase(databaseName(ownerId, storeId));
	}

	private async dataKey(): Promise<CryptoKey> {
		if (this.key) return this.key;
		const saved = await this.database.keys.get("data");
		this.key = saved?.key ?? (await createKey());
		if (!saved) await this.database.keys.put({ id: "data", key: this.key });
		return this.key;
	}

	async readDay(serviceDate: string): Promise<DiskDay | null> {
		const row = await this.database.days.get(serviceDate);
		if (!row) return null;
		try {
			return { state: await open<LedgerState>(await this.dataKey(), row.body), savedMs: row.savedMs };
		} catch {
			// 鍵が替わった・壊れた。取り直せるので捨てる
			await this.database.days.delete(serviceDate);
			return null;
		}
	}
	async writeDay(state: LedgerState, savedMs: number): Promise<void> {
		const body = await seal(await this.dataKey(), state);
		await this.database.days.put({ serviceDate: state.serviceDate, seq: state.seq, savedMs, body });
	}
	savedDates = () => this.database.days.toCollection().primaryKeys();
	deleteDays = (dates: readonly string[]) => this.database.days.bulkDelete([...dates]);

	async readQueue(): Promise<QueueItem[]> {
		const key = await this.dataKey();
		const rows = await this.database.queue.orderBy("deviceSeq").toArray();
		return Promise.all(rows.map(async ({ body, ...row }) => ({ ...(await open<Mutation>(key, body)), ...row })));
	}
	async writeQueueItem(item: QueueItem): Promise<void> {
		const { status, outcome, enqueuedMs, ...mutation } = item;
		const body = await seal(await this.dataKey(), mutation);
		await this.database.queue.put({
			mutationId: item.mutationId,
			deviceSeq: item.deviceSeq,
			status,
			outcome,
			enqueuedMs,
			body,
		});
	}
	deleteQueueItems = (ids: readonly string[]) => this.database.queue.bulkDelete([...ids]);

	/** タブが 2 つあっても同じ番号を渡さない */
	nextDeviceSeq(): Promise<number> {
		return this.database.transaction("rw", this.database.meta, async () => {
			const last = ((await this.database.meta.get("deviceSeq"))?.value as number | undefined) ?? 0;
			await this.database.meta.put({ key: "deviceSeq", value: last + 1 });
			return last + 1;
		});
	}
	async readMeta<T>(key: string): Promise<T | null> {
		return ((await this.database.meta.get(key))?.value as T | undefined) ?? null;
	}
	writeMeta = (key: string, value: unknown) => this.database.meta.put({ key, value });
	/** お客様のことが書かれうる控え（申し送り）。台帳と同じ鍵で暗号化する */
	async readSecret<T>(key: string): Promise<T | null> {
		const body = await this.readMeta<Sealed>(key);
		// 鍵が替わったものは読めない。取り直せるので捨てる
		return body ? open<T>(await this.dataKey(), body).catch(() => null) : null;
	}
	/** null なら消す */
	async writeSecret(key: string, value: unknown): Promise<void> {
		if (value === null) await this.database.meta.delete(key);
		else await this.writeMeta(key, await seal(await this.dataKey(), value));
	}

	/** 名前と電話を落として鍵を替える。長くつながっていない端末で使う */
	async redactAll(): Promise<void> {
		const dates = await this.savedDates();
		const states = await Promise.all(dates.map((date) => this.readDay(date)));
		const queue = await this.readQueue();
		const unsentNotes = await this.readSecret<unknown[]>(UNSENT_NOTES);
		this.key = await createKey();
		await this.database.keys.put({ id: "data", key: this.key });
		for (const day of states) if (day) await this.writeDay(redactState(day.state), day.savedMs);
		// 送っていない操作は消さない。鍵だけ替える
		for (const item of queue) await this.writeQueueItem(item);
		if (unsentNotes) await this.writeSecret(UNSENT_NOTES, unsentNotes);
	}
	close = () => this.database.close();
	destroy = () => this.database.delete();
}

/** 台帳が使う保存先。POS の画面の中では、端末に残さないものへ差し替える */
export type Disk = Pick<LedgerDisk, keyof LedgerDisk>;

const savedNames = async () => (await Dexie.getDatabaseNames()).filter((name) => name.startsWith(PREFIX));

/** 未送信の操作も含めて、この端末の台帳を全部消す。管理者がログインを止めた端末で使う */
export async function removeAllDisks(): Promise<void> {
	for (const name of await savedNames()) await Dexie.delete(name);
}

/** 担当から外れた店の台帳を消す。サーバーはもう受け取らないので、未送信の操作も残さない */
export async function removeLostDisks(ownerId: string, storeIds: readonly string[]): Promise<void> {
	const kept = new Set(storeIds.map((storeId) => databaseName(ownerId, storeId)));
	for (const name of await savedNames()) {
		if (name.startsWith(databaseName(ownerId, "")) && !kept.has(name)) await Dexie.delete(name);
	}
}

/**
 * 今の店・今の人以外の控えを消す。送っていない操作が残っているものだけは消さない
 * （消すと、受けた予約が無かったことになる。その人がその店を開き直したときに送られる）。
 */
export async function removeOtherDisks(ownerId: string | null, storeId: string | null): Promise<void> {
	const current = ownerId && storeId ? databaseName(ownerId, storeId) : null;
	for (const name of await savedNames()) {
		if (name === current) continue;
		const database = new LedgerDatabase(name);
		try {
			const unsent = await database.queue.filter((row) => row.status !== "acked").count();
			if (unsent > 0 || (await database.meta.get(UNSENT_NOTES))) {
				await database.days.clear();
				database.close();
				continue;
			}
		} catch {
			// 開けない控えは中身を確かめられないので消す
		}
		await database.delete();
	}
}
