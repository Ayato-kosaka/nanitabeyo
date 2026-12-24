import type { HandoverNote } from "@shared/contracts/booking";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { ApiError } from "../lib/api";
import { DemoServer, setDemoCut } from "./demo/localTransport";
import { LedgerDisk } from "./disk";
import { NotesStore } from "./notes";

let count = 0;
let server: DemoServer;
let disk: LedgerDisk;
const stores: NotesStore[] = [];
const onFailed = vi.fn();
const openStore = () => {
	const store = new NotesStore({ port: server.notes, disk, nowMs: server.nowMs, onFailed });
	stores.push(store);
	return store;
};
const input = (body: string, values: Partial<HandoverNote> = {}) => ({
	id: crypto.randomUUID(),
	serviceDate: server.today(),
	showUntil: null,
	servicePeriodId: null,
	isPinned: false,
	...values,
	body,
});
const bodies = (store: NotesStore, date = server.today()) => store.read(date).items?.map((note) => note.body);

beforeEach(async () => {
	const storeId = `demo-notes-${++count}`;
	server = new DemoServer(storeId, "standard");
	disk = new LedgerDisk("owner-1", storeId);
	onFailed.mockClear();
	for (const note of await server.notes.list(server.today())) await server.notes.remove(note.id);
});
afterEach(() => {
	setDemoCut(false);
	for (const store of stores.splice(0)) store.close();
});

describe("申し送り", () => {
	it("登録した内容がサーバーに保存され、重要なものが先に並ぶ", async () => {
		const store = openStore();
		await store.load(server.today());
		expect(await store.create(input("製氷機の修理は 25 日の予定です"), "田中")).toBe(true);
		expect(await store.create(input("個室の予約は 20 時まで", { isPinned: true }), "田中")).toBe(true);
		expect(await store.create(input("ワインの在庫を確認してください"), "田中")).toBe(true);
		expect(bodies(store)![0]).toBe("個室の予約は 20 時まで");
		expect((await server.notes.list(server.today())).map((note) => note.body)).toEqual(bodies(store));
	});

	it("切断中に登録・変更・確認した内容が、再読み込みしても残り、接続の回復後に送られる", async () => {
		const first = openStore();
		await first.load(server.today());
		await first.create(input("予備の椅子は倉庫にあります"), "田中");
		const saved = first.read(server.today()).items![0]!;
		setDemoCut(true);
		const added = input("宅配の受け取りは 16 時です");
		expect(await first.create(added, "高橋")).toBe(false);
		expect(await first.update(saved.id, { body: "予備の椅子は 2 階にあります" })).toBe(false);
		expect(first.pendingCount.get()).toBe(2);
		first.close();

		const second = openStore();
		await second.load(server.today());
		expect(bodies(second)).toEqual(expect.arrayContaining([added.body, "予備の椅子は 2 階にあります"]));
		expect(second.read(server.today()).items!.every((note) => note.isUnsent)).toBe(true);
		setDemoCut(false);
		await second.sync();
		expect(second.pendingCount.get()).toBe(0);
		expect((await server.notes.list(server.today())).map((note) => note.body).sort()).toEqual(
			[added.body, "予備の椅子は 2 階にあります"].sort(),
		);
	});

	it("ほかの端末が先に削除した申し送りの変更は、送信を止めずに知らせる", async () => {
		const store = openStore();
		await store.load(server.today());
		await store.create(input("本日の貸切は 18 時からです"), "田中");
		const note = store.read(server.today()).items![0]!;
		await server.notes.remove(note.id);
		await store.update(note.id, { isPinned: true });
		expect(onFailed).toHaveBeenCalledOnce();
		expect(store.pendingCount.get()).toBe(0);
		expect(bodies(store)).toEqual([]);
	});

	it("権限の不足で送れないときは、端末に残す", async () => {
		const port = {
			...server.notes,
			create: () => Promise.reject(new ApiError({ kind: "forbidden", status: 403 })),
		};
		const store = new NotesStore({ port, disk, nowMs: server.nowMs, onFailed });
		stores.push(store);
		await store.load(server.today());
		expect(await store.create(input("内容"), null)).toBe(false);
		expect(store.pendingCount.get()).toBe(1);
		expect(onFailed).not.toHaveBeenCalled();
	});

	it("端末に残す内容は暗号化する", async () => {
		const store = openStore();
		await store.load(server.today());
		setDemoCut(true);
		await store.create(input("山田様はそばアレルギーです"), "田中");
		const raw = await disk.readMeta<{ data: ArrayBuffer }>("notes:queue");
		expect(new TextDecoder().decode(raw!.data)).not.toContain("アレルギー");
	});
});
