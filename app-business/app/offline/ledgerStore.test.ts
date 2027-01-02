import Dexie from "dexie";
import type { LedgerCommand } from "@shared/domain/ledger/commands";
import { addDays } from "@shared/domain/serviceDate";
import type { LedgerState, Reservation } from "@shared/domain/ledger/types";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { newReservationCode } from "../features/ledger/booking/newReservationCode";
import { ApiError } from "../lib/api";
import { DemoServer, setDemoCut } from "./demo/localTransport";
import { findMovable, findMoveProposal, findRoom } from "./demo/testing";
import { LedgerDisk, removeAllDisks, removeLostDisks, removeOtherDisks } from "./disk";
import { LedgerStore, type LedgerStoreOptions, type SyncNotice } from "./ledgerStore";
import type { LedgerTransport, QueueItem } from "./types";

/**
 * お試しのサーバー役（本物の API と同じ約束で答える）を相手に、切断 → 操作 → 復帰を通す。
 * 日付は決めておく（お試しの店の予約は日付で変わる）。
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
const deferred = () => {
	let resolve = () => {};
	const promise = new Promise<void>((done) => (resolve = done));
	return { promise, resolve };
};
const tablesOf = (state: LedgerState | null, id: string) => (state?.seats[id] ?? []).map((seat) => seat.tableId);
const assign = (row: Reservation, tableId: string): LedgerCommand => ({
	type: "seating.assign",
	reservationId: row.id,
	tableIds: [tableId],
	base: { lockNo: row.lockNo },
});
/** 2 名が座れる卓が 2 つ空いている時刻と、その 2 卓 */
let room: ReturnType<typeof findRoom>;
const create = (
	tableId: string | null = room.tableIds[0],
	name = "弓削 沙織",
): Extract<LedgerCommand, { type: "reservation.create" }> => ({
	type: "reservation.create",
	id: crypto.randomUUID(),
	code: newReservationCode(),
	source: "phone",
	startMs: room.startMs,
	partySize: 2,
	tableIds: tableId ? [tableId] : null,
	details: {
		guestName: name,
		guestPhoneE164: `+81900000${1000 + ++count}`,
		guestEmail: `guest${count}@example.com`,
		allergies: ["そば"],
	},
});

beforeEach(async () => {
	vi.useFakeTimers({ now: Date.parse("2026-12-24T08:00:00Z"), toFake: ["Date"] });
	storeId = `demo-test-${++count}`;
	server = new DemoServer(storeId, "standard");
	room = findRoom((await server.transport.snapshot(server.today())).state, server.nowMs());
});
afterEach(async () => {
	setDemoCut(false);
	vi.restoreAllMocks();
	for (const store of stores.splice(0)) {
		await store.settled();
		store.close();
	}
	vi.useRealTimers();
});

describe("つながっているとき", () => {
	it("入れた予約が、画面にもサーバーにも同じ ID で載る", async () => {
		const store = openStore();
		await store.load(server.today());
		const command = create();
		expect(store.submit(command, server.today()).ok).toBe(true);
		// 返事を待たずに画面が変わる
		expect(tablesOf(store.read(server.today()).state, command.id)).toEqual([room.tableIds[0]]);
		await store.settled();
		const { state } = await server.transport.snapshot(server.today());
		expect(state.reservations[command.id]?.guestName).toBe("弓削 沙織");
		expect(store.status.get().pendingCount).toBe(0);
		expect(tablesOf(store.read(server.today()).state, command.id)).toEqual([room.tableIds[0]]);
	});

	it("置けないときは列に入れず、理由を返す", async () => {
		const store = openStore();
		await store.load(server.today());
		const { row, taken } = findMovable(store.read(server.today()).state!, server.nowMs());
		const result = store.submit(assign(row, taken), server.today());
		expect(result).toMatchObject({ ok: false, reason: { code: "table_occupied" } });
		expect(store.status.get().pendingCount).toBe(0);
	});

	it("権限が無い操作は、画面を変えずに断る", async () => {
		const store = openStore({ can: (permission) => permission !== "seating:write" });
		await store.load(server.today());
		const before = store.read(server.today()).state!;
		const { row, free } = findMovable(before, server.nowMs());
		const result = store.submit(assign(row, free), server.today());
		expect(result).toMatchObject({ ok: false, reason: { code: "permission_denied" } });
		expect(store.read(server.today()).state).toBe(before);
	});

	it("元に戻すと、動かす前の卓に戻る", async () => {
		const store = openStore();
		await store.load(server.today());
		const before = store.read(server.today()).state;
		const { row, free } = findMovable(before!, server.nowMs());
		const moved = store.submit(assign(row, free), server.today());
		if (!moved.ok) throw new Error(moved.reason.code);
		expect(tablesOf(store.read(server.today()).state, row.id)).toEqual([free]);
		await store.settled();
		expect(store.submit({ type: "batch.undo", batchId: moved.mutationId }, server.today()).ok).toBe(true);
		expect(tablesOf(store.read(server.today()).state, row.id)).toEqual(tablesOf(before, row.id));
		await store.settled();
		const { state } = await server.transport.snapshot(server.today());
		expect(tablesOf(state, row.id)).toEqual(tablesOf(before, row.id));
	});
});

describe("店長の «この 1 回だけ»", () => {
	const cancel = (row: Reservation): LedgerCommand => ({
		type: "reservation.action",
		id: row.id,
		action: "cancel",
		base: { lockNo: row.lockNo },
	});

	it("許した 1 件だけの束で、許したときと同じ中身を送る", async () => {
		const send = vi.fn(server.transport.send);
		const store = openStore({ transport: { ...server.transport, send } });
		await store.load(server.today());
		const row = findMovable(store.read(server.today()).state!, server.nowMs()).row;
		let approved: unknown;
		setDemoCut(true);
		store.submit(create(), server.today());
		const result = await store.submitWithApproval(cancel(row), server.today(), async (body) => {
			approved = JSON.parse(JSON.stringify(body));
			return "key-1";
		});
		expect(result).toMatchObject({ ok: true });
		store.submit(create(room.tableIds[1]), server.today());
		await store.settled();
		send.mockClear();
		await online(store);
		expect(send.mock.calls.map(([mutations, approval]) => [mutations.length, approval])).toEqual([
			[1, undefined],
			[1, "key-1"],
			[1, undefined],
		]);
		expect(JSON.parse(JSON.stringify({ mutations: send.mock.calls[1]![0] }))).toEqual(approved);
	});
	it("店長がやめたら何も変えない。置けない操作では店長を呼ばない", async () => {
		const store = openStore();
		await store.load(server.today());
		const { row, taken } = findMovable(store.read(server.today()).state!, server.nowMs());
		const approve = vi.fn(async () => null);
		expect(await store.submitWithApproval(cancel(row), server.today(), approve)).toBeNull();
		expect(store.read(server.today()).state!.reservations[row.id]!.status).toBe(row.status);
		expect(store.status.get().pendingCount).toBe(0);
		approve.mockClear();
		expect(await store.submitWithApproval(assign(row, taken), server.today(), approve)).toMatchObject({ ok: false });
		expect(approve).not.toHaveBeenCalled();
	});
});

describe("通信が切れたとき", () => {
	it("入れる・動かす・通す・帰すを溜めて、つながったら順に送る", async () => {
		const store = openStore();
		const notices: SyncNotice[] = [];
		store.onNotice((notice) => notices.push(notice));
		await store.load(server.today());
		setDemoCut(true);

		const command = create();
		const act = (next: LedgerCommand) => {
			const result = store.submit(next, server.today());
			if (!result.ok) throw new Error(result.reason.code);
		};
		act(command);
		act(assign(store.read(server.today()).state!.reservations[command.id]!, room.tableIds[1]));
		// 予約の時刻まで、つながらないまま営業している
		vi.setSystemTime(Date.now() + room.startMs - server.nowMs());
		act({ type: "reservation.action", id: command.id, action: "seat" });
		act({ type: "reservation.action", id: command.id, action: "leave" });
		await store.settled();
		expect(store.status.get()).toMatchObject({ connection: "line_down", pendingCount: 4 });
		expect(store.read(server.today()).state?.reservations[command.id]?.status).toBe("left");

		await online(store);
		expect(store.status.get()).toMatchObject({ connection: "online", pendingCount: 0, rejectedCount: 0 });
		expect(notices).toEqual([{ kind: "sent", count: 4 }]);
		const { state } = await server.transport.snapshot(server.today());
		// 通知の宛先も、切れている間に入力した値のまま届く
		expect(state.reservations[command.id]?.guestEmail).toBe(command.details!.guestEmail);
		expect(state.reservations[command.id]?.status).toBe("left");
		expect(tablesOf(state, command.id)).toEqual([room.tableIds[1]]);
	});

	/** #2398 サーバーが答えた後、その答えが端末に届くまでを、arrive を呼ぶまで延ばす */
	const holdBack = (date: string) => {
		const [answered, arrived] = [deferred(), deferred()];
		const snapshot: LedgerTransport["snapshot"] = async (day) => {
			const answer = await server.transport.snapshot(day);
			if (day !== date) return answer;
			answered.resolve();
			await arrived.promise;
			return answer;
		};
		return { transport: { ...server.transport, snapshot }, answered: answered.promise, arrive: arrived.resolve };
	};

	it("最初の読み込みの途中で通信が切れたら、読み込みが終わった後に、切れていることを示す", async () => {
		const { transport, answered, arrive } = holdBack(server.today());
		const store = openStore({ transport });
		const loading = store.load(server.today());
		await answered;
		setDemoCut(true);
		// 切れたことの確認が終わった後に、切れる前の答えが届く
		await store.settled();
		arrive();
		await loading;
		await vi.waitFor(() => expect(store.status.get().connection).toBe("line_down"));
		expect(store.read(server.today()).state).not.toBeNull();
		await online(store);
		expect(store.status.get().connection).toBe("online");
	});

	it("切れたと分かった後に、切れる前に始めた別の日の読み込みが終わっても、接続中に戻さない", async () => {
		const other = addDays(server.today(), 1);
		const { transport, answered, arrive } = holdBack(other);
		const store = openStore({ transport });
		await store.load(server.today());
		const loading = store.load(other);
		await answered;
		setDemoCut(true);
		await store.requestSync();
		expect(store.status.get().connection).toBe("line_down");
		const seen: string[] = [];
		const stop = store.status.subscribe(() => seen.push(store.status.get().connection));
		arrive();
		await loading;
		await store.settled();
		stop();
		expect(store.read(other).state).not.toBeNull();
		expect(seen).not.toContain("online");
	});

	/** 端末の回線が切れた・戻ったことを、ブラウザーの合図で伝える */
	const setLine = (isUp: boolean) => {
		vi.spyOn(navigator, "onLine", "get").mockReturnValue(isUp);
		dispatchEvent(new Event(isUp ? "online" : "offline"));
	};

	it("読み込みの途中で端末の回線が切れたら、切れる前の答えが届いても、接続中に戻さない", async () => {
		const { transport, answered, arrive } = holdBack(server.today());
		const store = openStore({ transport });
		const loading = store.load(server.today());
		await answered;
		setDemoCut(true);
		setLine(false);
		const seen: string[] = [];
		const stop = store.status.subscribe(() => seen.push(store.status.get().connection));
		arrive();
		await loading;
		await store.settled();
		stop();
		expect(seen).not.toContain("online");
		expect(store.status.get().connection).toBe("line_down");
	});

	it("続きを取り込む途中で端末の回線が切れたら、切れる前の答えが届いても、接続中に戻さない", async () => {
		const [answered, arrived] = [deferred(), deferred()];
		const changes: LedgerTransport["changes"] = async (since) => {
			const answer = await server.transport.changes(since);
			answered.resolve();
			await arrived.promise;
			return answer;
		};
		const store = openStore({ transport: { ...server.transport, changes } });
		await store.load(server.today());
		const syncing = store.requestSync();
		await answered.promise;
		setDemoCut(true);
		setLine(false);
		const seen: string[] = [];
		const stop = store.status.subscribe(() => seen.push(store.status.get().connection));
		arrived.resolve();
		await syncing;
		await store.settled();
		stop();
		expect(seen).not.toContain("online");
	});

	it("台帳の日を使わない画面でも、端末の回線が戻ったら、接続中に戻る", async () => {
		const store = openStore();
		await store.settled();
		setLine(false);
		await store.requestSync();
		expect(store.status.get().connection).toBe("line_down");
		setLine(true);
		await store.settled();
		expect(store.status.get().connection).toBe("online");
	});

	it("読み込みだけが通信の失敗で終わった場合も、数秒のうちに読み込み直す", async () => {
		// 台帳の変更の合図が来ない間も、読み込み直すこと
		const store = openStore({ transport: { ...server.transport, onSignal: () => () => {} } });
		await store.load(server.today());
		await online(store);
		setDemoCut(true);
		const other = addDays(server.today(), 1);
		await store.load(other);
		expect(store.status.get().connection).toBe("line_down");
		setDemoCut(false);
		await vi.waitFor(() => expect(store.read(other).state).not.toBeNull(), { timeout: 4_000 });
		expect(store.status.get().connection).toBe("online");
	});

	it("配席の確定後の席の移動は、つながっている間だけ受け付ける", async () => {
		const store = openStore();
		await store.load(server.today());
		store.submit({ type: "day.freeze", override: "確認済み" }, server.today());
		await store.settled();
		const { state } = store.read(server.today());
		expect(state?.day?.state).toBe("frozen");
		const { startMs, partySize, proposal } = findMoveProposal(state!, server.nowMs());
		const command = { ...create(null), startMs, partySize };
		const confirmed = { ...command, confirmedMoves: proposal };
		const codeOf = (next: LedgerCommand) => {
			const result = store.preview(next, server.today());
			return result.ok ? "ok" : result.reason.code;
		};
		expect([codeOf(command), codeOf(confirmed)]).toEqual(["moves_unconfirmed", "ok"]);
		setDemoCut(true);
		await store.requestSync();
		await store.settled();
		expect(store.status.get().connection).toBe("line_down");
		expect([codeOf(command), codeOf(confirmed)]).toEqual(["full", "moves_offline"]);

		await online(store);
		expect(store.submit(confirmed, server.today()).ok).toBe(true);
		const expectMoved = (after: LedgerState | null) => {
			for (const { reservationId, to } of proposal.moves) expect(tablesOf(after, reservationId)).toEqual(to);
			expect(tablesOf(after, command.id)).toEqual(proposal.tableIds);
		};
		// 送り終える前に通信が切れても、確認して登録した移動は画面に残り、つながった後にサーバーも同じ卓になる
		setDemoCut(true);
		await store.settled();
		expect(store.status.get()).toMatchObject({ connection: "line_down", pendingCount: 1 });
		expectMoved(store.read(server.today()).state);
		await online(store);
		expectMoved((await server.transport.snapshot(server.today())).state);
	});

	it("確認した後にほかの端末が配席を変えていたら、断られた操作と新しい案を返す（#2302）", async () => {
		const store = openStore();
		await store.load(server.today());
		store.submit({ type: "day.freeze", override: "確認済み" }, server.today());
		await store.settled();
		const { state } = store.read(server.today());
		const { startMs, partySize, proposal } = findMoveProposal(state!, server.nowMs());
		const moved = state!.reservations[proposal.moves[0]!.reservationId]!;
		// ほかの端末の変更が届く前に登録する
		const other = server.actAsOther(
			{ type: "seating.lock", reservationId: moved.id, lock: "table", base: { lockNo: moved.lockNo } },
			server.today(),
		);
		const result = store.submit({ ...create(null), startMs, partySize, confirmedMoves: proposal }, server.today());
		expect(result.ok).toBe(true);
		expect((await other).outcome).toBe("applied");
		const [codes, listed]: [unknown[], number[]] = [[], []];
		store.rejected.subscribe(() => listed.push(store.rejected.get().length));
		const onUnanswered = vi.fn();
		const tell = (item: QueueItem) => {
			codes.push(item.outcome?.reason?.code);
			return true;
		};
		expect(await store.isRefused(result.ok ? result.mutationId : "", { tell, onUnanswered })).toBe(true);
		expect(codes).toEqual(["moves_changed"]);
		// 登録画面で伝えた操作は、一瞬でも «送れなかった操作» に出さない
		expect(listed).toEqual([]);
		// 受け付けられた操作は «断られた» に数えない
		const plain = store.submit(create(), server.today());
		expect(await store.isRefused(plain.ok ? plain.mutationId : "", { tell, onUnanswered })).toBe(false);
		expect(onUnanswered).not.toHaveBeenCalled();
	});

	/** 配席を確定した日に、確認した席の移動を付けて登録し、その送信中に通信が切れた状態 */
	const cutWhileMoving = async () => {
		const store = openStore();
		await store.load(server.today());
		store.submit({ type: "day.freeze", override: "確認済み" }, server.today());
		await store.settled();
		const { state } = store.read(server.today());
		const { startMs, partySize, proposal } = findMoveProposal(state!, server.nowMs());
		const command = { ...create(null), startMs, partySize, confirmedMoves: proposal };
		const result = store.submit(command, server.today());
		if (!result.ok) throw new Error(result.reason.code);
		setDemoCut(true);
		const [onUnanswered, onAnswered] = [vi.fn(), vi.fn()];
		const answer = store.isRefused(result.mutationId, { tell: () => true, onUnanswered });
		void answer.then(onAnswered);
		await store.settled();
		await vi.waitFor(() => expect(onUnanswered).toHaveBeenCalledTimes(1));
		return { store, command, proposal, answer, onUnanswered, onAnswered };
	};

	it("送信中に通信が切れたら、受け付けられたとも断られたとも答えず、回復後に届いた答えを返す（#2302）", async () => {
		const { store, command, proposal, answer, onUnanswered, onAnswered } = await cutWhileMoving();
		expect(onAnswered).not.toHaveBeenCalled();
		// 未確定の間は、登録する予約にも、移すほかの予約にも «未送信» を付ける
		const unsent = store.unsent.get();
		expect(unsent.get(command.id)).toBe("new");
		expect(proposal.moves.map((move) => unsent.get(move.reservationId))).toEqual(proposal.moves.map(() => "changed"));

		await online(store);
		expect(await answer).toBe(false);
		expect(onUnanswered).toHaveBeenCalledTimes(1);
		expect(store.returned.get()).toEqual([]);
		expect(tablesOf(store.read(server.today()).state, command.id)).toEqual(proposal.tableIds);
	});

	it("切断が長く席の移動が行われなかったら、登録した予約と移すはずだった予約の両方を «変わった予約» に残す（#2302）", async () => {
		const { store, command, proposal, answer } = await cutWhileMoving();
		vi.setSystemTime(Date.now() + 60_000);
		await online(store);
		expect(await answer).toBe(false);
		const { state } = store.read(server.today());
		expect(state?.reservations[command.id]?.isUnassigned).toBe(true);
		const returned = store.returned.get();
		expect(returned.map(({ reservationId, from, to, kind }) => ({ reservationId, from, to, kind }))).toEqual([
			{ reservationId: command.id, from: proposal.tableIds, to: [], kind: "unassigned" },
			...proposal.moves.map((move) => ({
				reservationId: move.reservationId,
				from: move.to,
				to: move.from,
				kind: "not_moved",
			})),
		]);
		// 1 件を確認しても、同じ操作で変わったほかの予約は残す
		store.dismissReturned(returned[1]!);
		expect(store.returned.get()).toEqual(returned.filter((_, index) => index !== 1));
	});

	it("サーバーの答えを待つ間に登録画面を閉じていたら、断られた操作を一覧に残して知らせる（#2302）", async () => {
		const store = openStore();
		await store.load(server.today());
		await store.settled();
		const notices: SyncNotice[] = [];
		store.onNotice((notice) => notices.push(notice));
		const [tableId] = room.tableIds;
		const block = { id: crypto.randomUUID(), tableId, startMs: room.startMs, endMs: room.startMs + 30 * 60_000 };
		const other = server.actAsOther({ type: "block.add", blocks: [block] }, server.today());
		const result = store.submit(create(tableId), server.today());
		expect(result.ok).toBe(true);
		expect((await other).outcome).toBe("applied");
		const mutationId = result.ok ? result.mutationId : "";
		expect(await store.isRefused(mutationId, { tell: () => false, onUnanswered: () => {} })).toBe(true);
		expect(store.rejected.get().map((item) => item.mutationId)).toEqual([mutationId]);
		expect(notices).toEqual([{ kind: "rejected", count: 1 }]);
	});

	it("画面を閉じて開き直しても、送っていない操作と台帳が残っている", async () => {
		const first = openStore();
		await first.load(server.today());
		await first.settled();
		setDemoCut(true);
		const command = create();
		first.submit(command, server.today());
		await first.settled();
		first.close();

		const second = openStore();
		await second.load(server.today());
		expect(second.status.get().pendingCount).toBe(1);
		expect(second.read(server.today()).savedMs).not.toBeNull();
		expect(tablesOf(second.read(server.today()).state, command.id)).toEqual([room.tableIds[0]]);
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
		const mine = create();
		store.submit(mine, server.today());
		await store.settled();
		const theirs = create(room.tableIds[0], "真柴");
		await server.actAsOther(theirs, server.today());

		// 30 秒より前に押された操作は «切れている間のもの» として、断らずに合わせる
		vi.setSystemTime(Date.now() + 5 * 60_000);
		await online(store);
		const state = store.read(server.today()).state!;
		expect(state.reservations[mine.id]?.status).toBe("confirmed");
		expect(state.reservations[theirs.id]?.status).toBe("confirmed");
		expect(tablesOf(state, theirs.id)).toEqual([room.tableIds[0]]);
		expect(tablesOf(state, mine.id)).not.toEqual([room.tableIds[0]]);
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
		const command = create();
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
		store.submit(create(), server.today());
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
		store.submit(create(), server.today());
		await store.settled();
		const text = await dump(`nb-ledger:owner-1:${storeId}`);
		expect(text).toContain(server.today());
		expect(text).not.toContain("弓削");
		expect(text).not.toContain("みなと商事");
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
		first.submit(create(), server.today());
		await first.settled();
		first.close();
		vi.setSystemTime(Date.now() + 73 * 3_600_000);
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
		unsent.submit(create(), server.today());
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

	it("担当から外れた店の台帳は、未送信の操作も含めて消す。ほかの店と、ほかの人の台帳は残す", async () => {
		const open = async (ownerId: string, id: string) => {
			const store = openStore({ ownerId, storeId: id });
			await store.load(server.today());
			setDemoCut(true);
			store.submit(create(), server.today());
			await store.settled();
			setDemoCut(false);
			store.close();
			return `nb-ledger:${ownerId}:${id}`;
		};
		const lost = await open("owner-a", "store-lost");
		const kept = await open("owner-a", "store-kept");
		const others = await open("owner-b", "store-lost");
		await removeLostDisks("owner-a", ["store-kept"]);
		const names = await Dexie.getDatabaseNames();
		expect(names).not.toContain(lost);
		expect(names).toEqual(expect.arrayContaining([kept, others]));
		await removeAllDisks();
		expect((await Dexie.getDatabaseNames()).filter((name) => name.startsWith("nb-ledger:"))).toEqual([]);
	});
});

describe("動いた所を見せる", () => {
	it("別の日へ動かした予約は、送る前から元の日に無く、動く先の日にだけ出る。戻すと帰る", async () => {
		const store = openStore();
		const [today, tomorrow] = [server.today(), addDays(server.today(), 1)];
		await store.load(today);
		await store.load(tomorrow);
		const command = create(null);
		store.submit(command, today);
		await store.settled();

		setDemoCut(true);
		const startMs = findRoom(store.read(tomorrow).state!, server.nowMs() + 86_400_000 - 3_600_000).startMs;
		const moved = store.submit({ type: "reservation.update", id: command.id, changes: { startMs } }, tomorrow);
		if (!moved.ok) throw new Error(moved.reason.code);
		const days = () => [today, tomorrow].map((date) => store.read(date).state?.reservations[command.id]?.startMs);
		expect(days()).toEqual([undefined, startMs]);
		await online(store);
		expect(days()).toEqual([undefined, startMs]);

		expect(store.submit({ type: "batch.undo", batchId: moved.mutationId }, today).ok).toBe(true);
		await store.settled();
		expect(days()).toEqual([command.startMs, undefined]);
	});

	it("切れている間だけ、まだ送っていない予約に印が付く。新しく入れた物は «新» のまま", async () => {
		const store = openStore();
		await store.load(server.today());
		setDemoCut(true);
		const command = create();
		store.submit(command, server.today());
		store.submit({ type: "reservation.update", id: command.id, changes: { staffNote: "窓側" } }, server.today());
		expect(store.unsent.get().get(command.id)).toBe("new");
		await online(store);
		expect(store.unsent.get().size).toBe(0);
	});

	it("«元に戻す» も、戻した予約に未送信の印が付く", async () => {
		const store = openStore();
		await store.load(server.today());
		const command = create();
		store.submit(command, server.today());
		const changed = store.submit(
			{ type: "reservation.update", id: command.id, changes: { staffNote: "窓側" } },
			server.today(),
		);
		await store.settled();
		expect(store.unsent.get().size).toBe(0);
		setDemoCut(true);
		if (!changed.ok) throw new Error(changed.reason.code);
		store.submit({ type: "batch.undo", batchId: changed.mutationId }, server.today());
		expect(store.unsent.get().get(command.id)).toBe("changed");
	});

	it("ほかの端末が動かした札だけを «動いた» と数え、自分が動かした札は数えない", async () => {
		const store = openStore();
		await store.load(server.today());
		const { row, free } = findMovable(store.read(server.today()).state!, server.nowMs());
		const from = tablesOf(store.read(server.today()).state, row.id);
		store.submit(assign(row, free), server.today());
		await store.settled();
		expect(store.moves.get()).toEqual([]);
		const now = store.read(server.today()).state!.reservations[row.id]!;
		await server.actAsOther(assign(now, from[0]!), server.today());
		await store.requestSync();
		// 直前に自分が押した札は «自分が動かした» とみなす。別の札を動かしてから確かめる
		store.submit(create(null), server.today());
		await store.settled();
		await server.actAsOther(assign(store.read(server.today()).state!.reservations[row.id]!, free), server.today());
		await store.requestSync();
		await store.settled();
		expect(store.moves.get()).toMatchObject([{ reservationId: row.id, from, to: [free], because: null }]);
		// 続けて自分が動かしたら、前の移動の «どこから» を残さない
		store.submit(assign(store.read(server.today()).state!.reservations[row.id]!, from[0]!), server.today());
		await store.settled();
		expect(store.moves.get()).toEqual([]);
	});

	it("切れている間に決めた卓が、つながったら埋まっていたら «どこからどこへ» を残す", async () => {
		const store = openStore();
		await store.load(server.today());
		setDemoCut(true);
		const mine = create();
		store.submit(mine, server.today());
		await store.settled();
		const theirs = { ...create(room.tableIds[0], "先に取った人") };
		await server.actAsOther(theirs, server.today());
		vi.setSystemTime(Date.now() + 60_000);
		await online(store);
		const [change] = store.returned.get();
		expect(change).toMatchObject({ reservationId: mine.id, from: [room.tableIds[0]] });
		expect(change!.to).toEqual(tablesOf(store.read(server.today()).state, mine.id));
		store.dismissReturned(change!);
		expect(store.returned.get()).toEqual([]);
	});
});

describe("写しに入っていない物を読む", () => {
	it("カレンダーは、開いている日の変更も数え、範囲の日をすべて返す", async () => {
		const store = openStore();
		const today = server.today();
		await store.load(today);
		const count = async () => (await server.reads.calendar(today, addDays(today, 3))).map((day) => day.groups);
		const before = await count();
		expect(before).toHaveLength(4);
		store.submit(create(), today);
		await store.settled();
		expect(await count()).toEqual([before[0]! + 1, ...before.slice(1)]);
	});

	it("予約の記録に、だれが何を変えたかが新しい順に残り、電話の一部で客が引ける", async () => {
		const store = openStore();
		await store.load(server.today());
		const command = create();
		store.submit(command, server.today());
		store.submit({ type: "seating.lock", reservationId: command.id, lock: "none" }, server.today());
		await store.settled();
		const { items } = await server.reads.history(command.id, null);
		expect(items.map((item) => [item.kind, item.actor.name])).toEqual([
			["unlocked", "ホール"],
			["created", "ホール"],
		]);
		const phone = command.details!.guestPhoneE164!;
		const found = await server.reads.findGuests(`0${phone.slice(3)}`);
		const email = command.details!.guestEmail;
		expect(found).toMatchObject([{ name: "弓削 沙織", phoneE164: phone, email, allergies: ["そば"] }]);
	});
});

describe("お試しの店舗のお断りの記録（#2303）", () => {
	it("理由を台帳から決め、同じ id は 1 件のまま。取り消しは何度送っても成功する", async () => {
		const { state } = await server.transport.snapshot(server.today());
		const id = crypto.randomUUID();
		const ask = { id, date: server.today(), minute: 19 * 60, source: "phone" as const };
		const big = Math.max(...Object.values(state.tables).map((table) => table.maxParty)) * 10;
		expect(await server.declined.record({ ...ask, partySize: Math.min(99, big) })).toMatchObject({ id, isFull: true });
		// 営業時間の外は «満席» に数えない
		expect(await server.declined.record({ ...ask, minute: 5 * 60, partySize: 2 })).toMatchObject({ isFull: false });
		await server.declined.cancel(id);
		await server.declined.cancel(id);
		setDemoCut(true);
		await expect(server.declined.record({ ...ask, partySize: 2 })).rejects.toBeInstanceOf(ApiError);
	});
});
