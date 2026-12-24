import Dexie from "dexie";
import type { LedgerCommand } from "@shared/domain/ledger/commands";
import type { LedgerState } from "@shared/domain/ledger/types";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { newReservationCode } from "../features/ledger/newReservation";
import { ApiError } from "../lib/api";
import { DemoServer, setDemoCut } from "./demo/localTransport";
import { LedgerDisk, removeOtherDisks } from "./disk";
import { LedgerStore, type LedgerStoreOptions, type SyncNotice } from "./ledgerStore";
import type { LedgerTransport } from "./types";

/**
 * お試しのサーバー役（本物の API と同じ約束で答える）を相手に、切断 → 操作 → 復帰を通す。
 * 卓 T6・T11 は、お試しの今日の夜に必ず空いている。
 */
let count = 0;
let server: DemoServer;
let storeId: string;
const stores: LedgerStore[] = [];

const openStore = (options: Partial<LedgerStoreOptions> = {}) => {
	const store = new LedgerStore({
		storeId,
		ownerId: "owner-1",
		transport: server.transport,
		today: server.today,
		actor: () => ({ kind: "staff", id: "s-hall", name: "ホール" }),
		can: () => true,
		clock: server.nowMs,
		...options,
	});
	stores.push(store);
	return store;
};
const online = async (store: LedgerStore) => {
	setDemoCut(false);
	await store.requestSync();
	await store.settled();
};
const rowNamed = (state: LedgerState | null, name: string) => {
	const row = Object.values(state?.reservations ?? {}).find((item) => item.guestName === name);
	if (!row) throw new Error(`${name} がいない`);
	return row;
};
const tablesOf = (state: LedgerState | null, id: string) => (state?.seats[id] ?? []).map((seat) => seat.tableId);
const assign = (state: LedgerState | null, name: string, tableId: string): LedgerCommand => {
	const row = rowNamed(state, name);
	return { type: "seating.assign", reservationId: row.id, tableIds: [tableId], base: { lockNo: row.lockNo } };
};
const create = (
	tableId: string | null,
	name = "弓削 沙織",
): Extract<LedgerCommand, { type: "reservation.create" }> => ({
	type: "reservation.create",
	id: crypto.randomUUID(),
	code: newReservationCode(),
	source: "phone",
	startMs: server.nowMs() - (server.nowMs() % 900_000) + 3_600_000,
	partySize: 2,
	tableIds: tableId ? [tableId] : null,
	details: { guestName: name, guestPhoneE164: `+81900000${1000 + ++count}`, allergies: ["そば"] },
});

beforeEach(() => {
	storeId = `demo-test-${++count}`;
	server = new DemoServer(storeId, "standard");
});
afterEach(async () => {
	setDemoCut(false);
	for (const store of stores.splice(0)) {
		await store.settled();
		store.close();
	}
	vi.restoreAllMocks();
});

describe("つながっているとき", () => {
	it("入れた予約が、画面にもサーバーにも同じ ID で載る", async () => {
		const store = openStore();
		await store.load(server.today());
		const command = create("t-T6");
		expect(store.submit(command, server.today()).ok).toBe(true);
		// 返事を待たずに画面が変わる
		expect(tablesOf(store.read(server.today()).state, command.id)).toEqual(["t-T6"]);
		await store.settled();
		const { state } = await server.transport.snapshot(server.today());
		expect(state.reservations[command.id]?.guestName).toBe("弓削 沙織");
		expect(store.status.get().pendingCount).toBe(0);
		expect(tablesOf(store.read(server.today()).state, command.id)).toEqual(["t-T6"]);
	});

	it("置けないときは列に入れず、理由を返す", async () => {
		const store = openStore();
		await store.load(server.today());
		const result = store.submit(assign(store.read(server.today()).state, "野々村", "t-T1"), server.today());
		expect(result).toMatchObject({ ok: false, reason: { code: "table_occupied" } });
		expect(store.status.get().pendingCount).toBe(0);
	});

	it("権限が無い操作は、画面を変えずに断る", async () => {
		const store = openStore({ can: (permission) => permission !== "seating:write" });
		await store.load(server.today());
		const before = store.read(server.today()).state;
		const result = store.submit(assign(before, "野々村", "t-T6"), server.today());
		expect(result).toMatchObject({ ok: false, reason: { code: "permission_denied" } });
		expect(store.read(server.today()).state).toBe(before);
	});

	it("元に戻すと、動かす前の卓に戻る", async () => {
		const store = openStore();
		await store.load(server.today());
		const row = rowNamed(store.read(server.today()).state, "梶原");
		const moved = store.submit(assign(store.read(server.today()).state, "梶原", "t-T6"), server.today());
		if (!moved.ok) throw new Error(moved.reason.code);
		await store.settled();
		expect(store.submit({ type: "batch.undo", batchId: moved.mutationId }, server.today()).ok).toBe(true);
		expect(tablesOf(store.read(server.today()).state, row.id)).toEqual(["t-T1"]);
		await store.settled();
		const { state } = await server.transport.snapshot(server.today());
		expect(tablesOf(state, row.id)).toEqual(["t-T1"]);
	});
});

describe("通信が切れたとき", () => {
	it("入れる・動かす・通す・帰すを溜めて、つながったら順に送る", async () => {
		const store = openStore();
		const notices: SyncNotice[] = [];
		store.onNotice((notice) => notices.push(notice));
		await store.load(server.today());
		setDemoCut(true);

		const command = create("t-T6");
		const act = (next: LedgerCommand) => {
			const result = store.submit(next, server.today());
			if (!result.ok) throw new Error(result.reason.code);
		};
		act(command);
		act(assign(store.read(server.today()).state, "弓削 沙織", "t-T11"));
		act({ type: "reservation.action", id: command.id, action: "seat" });
		act({ type: "reservation.action", id: command.id, action: "leave" });
		await store.settled();
		expect(store.status.get()).toMatchObject({ connection: "line_down", pendingCount: 4 });
		expect(store.read(server.today()).state?.reservations[command.id]?.status).toBe("left");

		await online(store);
		expect(store.status.get()).toMatchObject({ connection: "online", pendingCount: 0, rejectedCount: 0 });
		expect(notices).toEqual([{ kind: "sent", count: 4 }]);
		const { state } = await server.transport.snapshot(server.today());
		expect(state.reservations[command.id]?.status).toBe("left");
		expect(tablesOf(state, command.id)).toEqual(["t-T11"]);
	});

	it("画面を閉じて開き直しても、送っていない操作と台帳が残っている", async () => {
		const first = openStore();
		await first.load(server.today());
		await first.settled();
		setDemoCut(true);
		const command = create("t-T6");
		first.submit(command, server.today());
		await first.settled();
		first.close();

		const second = openStore();
		await second.load(server.today());
		expect(second.status.get().pendingCount).toBe(1);
		expect(second.read(server.today()).savedMs).not.toBeNull();
		expect(tablesOf(second.read(server.today()).state, command.id)).toEqual(["t-T6"]);
		await online(second);
		expect((await server.transport.snapshot(server.today())).state.reservations[command.id]).toBeDefined();
	});

	it("送った直後に切れて返事が届かなくても、二重に入らない", async () => {
		let isAnswerLost = true;
		const transport: LedgerTransport = {
			...server.transport,
			send: async (mutations) => {
				const outcomes = await server.transport.send(mutations);
				if (!isAnswerLost) return outcomes;
				isAnswerLost = false;
				throw new ApiError({ kind: "offline" });
			},
		};
		const store = openStore({ transport });
		await store.load(server.today());
		const before = Object.keys(store.read(server.today()).state!.reservations).length;
		store.submit(create(null), server.today());
		await store.settled();
		expect(store.status.get().pendingCount).toBe(1);
		await online(store);
		expect(store.status.get().pendingCount).toBe(0);
		expect(Object.keys((await server.transport.snapshot(server.today())).state.reservations)).toHaveLength(before + 1);
	});

	it("切れている間に同じ卓が埋まっていたら、どちらの予約も消さずに人へ聞く", async () => {
		const store = openStore();
		const notices: SyncNotice[] = [];
		store.onNotice((notice) => notices.push(notice));
		await store.load(server.today());
		setDemoCut(true);
		const mine = create("t-T6", "弓削 沙織");
		store.submit(mine, server.today());
		await store.settled();
		const theirs = create("t-T6", "真柴");
		await server.actAsOther(theirs, server.today());

		// 30 秒より前に押された操作は «切れている間のもの» として、断らずに合わせる
		const later = Date.now() + 5 * 60_000;
		vi.spyOn(Date, "now").mockImplementation(() => later);
		await online(store);
		const state = store.read(server.today()).state!;
		expect(state.reservations[mine.id]?.status).toBe("confirmed");
		expect(state.reservations[theirs.id]?.status).toBe("confirmed");
		expect(tablesOf(state, theirs.id)).toEqual(["t-T6"]);
		expect(tablesOf(state, mine.id)).not.toEqual(["t-T6"]);
		expect(store.status.get().pendingCount).toBe(0);
		expect(notices.some((notice) => notice.kind === "sent")).toBe(true);
	});

	it("サーバーが断った操作は、画面から外したうえで «送れなかった操作» に残す", async () => {
		const transport: LedgerTransport = {
			...server.transport,
			send: async (mutations) => {
				await server.transport.changes(0);
				return mutations.map(({ mutationId }) => ({
					mutationId,
					outcome: "rejected",
					code: "day_state",
					reason: null,
					warnings: [],
					seq: null,
				}));
			},
		};
		const store = openStore({ transport });
		await store.load(server.today());
		const command = create("t-T6");
		store.submit(command, server.today());
		await store.settled();
		expect(store.rejected.get()).toHaveLength(1);
		expect(store.read(server.today()).state?.reservations[command.id]).toBeUndefined();
		await store.dismissRejected(store.rejected.get()[0]!.mutationId);
		expect(store.status.get().rejectedCount).toBe(0);
	});

	it("ログインが切れても、送っていない操作を消さない", async () => {
		const transport: LedgerTransport = {
			...server.transport,
			send: () => Promise.reject(new ApiError({ kind: "session_expired", status: 401 })),
		};
		const store = openStore({ transport });
		await store.load(server.today());
		store.submit(create("t-T6"), server.today());
		await store.settled();
		expect(store.status.get().pendingCount).toBe(1);
	});
});

describe("端末に残すもの", () => {
	const dump = async (name: string) => {
		const database = await new Dexie(name).open();
		const rows = await Promise.all(database.tables.map((table) => table.toArray()));
		database.close();
		return JSON.stringify(rows, (_key, value: unknown) =>
			value instanceof ArrayBuffer ? new TextDecoder().decode(value) : value,
		);
	};

	it("氏名も電話も、読める形では書かれていない", async () => {
		const store = openStore();
		await store.load(server.today());
		setDemoCut(true);
		store.submit(create("t-T6"), server.today());
		await store.settled();
		const text = await dump(`nb-ledger:owner-1:${storeId}`);
		expect(text).toContain(server.today());
		expect(text).not.toContain("弓削");
		expect(text).not.toContain("野々村");
		expect(text).not.toContain("+8190");
	});

	it("先の日の台帳は、氏名を伏せて残す", async () => {
		const store = openStore();
		const later = new Date(Date.parse(server.today()) + 10 * 86_400_000).toISOString().slice(0, 10);
		await store.load(later);
		await store.settled();
		const disk = new LedgerDisk("owner-1", storeId);
		const saved = await disk.readDay(later);
		disk.close();
		const rows = Object.values(saved!.state.reservations);
		expect(rows.length).toBeGreaterThan(0);
		expect(rows.every((row) => row.guestName === null && row.guestPhoneE164 === null)).toBe(true);
	});

	it("3 日つながらなかった端末は、氏名を伏せる。送っていない操作は残す", async () => {
		const first = openStore();
		await first.load(server.today());
		await first.settled();
		setDemoCut(true);
		first.submit(create("t-T6"), server.today());
		await first.settled();
		first.close();
		vi.spyOn(Date, "now").mockReturnValue(Date.now() + 73 * 3_600_000);
		const second = openStore({ clock: () => server.nowMs() });
		await second.load(server.today());
		const rows = Object.values(second.read(server.today()).state!.reservations);
		expect(rows.filter((row) => row.guestName !== null).map((row) => row.guestName)).toEqual(["弓削 沙織"]);
		expect(second.status.get().pendingCount).toBe(1);
	});

	it("店や人を切り替えると前の控えを消す。送っていない操作がある控えだけは残す", async () => {
		const sent = openStore({ ownerId: "owner-sent" });
		await sent.load(server.today());
		await sent.settled();
		sent.close();
		const unsent = openStore({ ownerId: "owner-unsent" });
		await unsent.load(server.today());
		setDemoCut(true);
		unsent.submit(create("t-T6"), server.today());
		await unsent.settled();
		unsent.close();
		await removeOtherDisks("owner-next", storeId);
		const names = await Dexie.getDatabaseNames();
		expect(names).not.toContain(`nb-ledger:owner-sent:${storeId}`);
		expect(names).toContain(`nb-ledger:owner-unsent:${storeId}`);
		const disk = new LedgerDisk("owner-unsent", storeId);
		expect(await disk.savedDates()).toEqual([]);
		expect(await disk.readQueue()).toHaveLength(1);
		disk.close();
	});
});
