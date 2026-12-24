import { beforeEach, describe, expect, it, vi } from "vitest";
import type { ChannelEvents, PracticeSite, PracticeSiteInput } from "@shared/contracts/channels";
import { demoServer } from "../../offline/demo/localTransport";
import type { DemoRequest } from "../guests/demo";
import { answerChannels } from "./demo";

const storeId = "demo-channels";
const server = demoServer(storeId);
const request = async (rest: string, body?: PracticeSiteInput) => {
	const today = server.today();
	const { state } = await server.transport.snapshot(today);
	const input = { rest, method: body ? "POST" : "GET", body, today, nowMs: server.nowMs(), state, storeId };
	return answerChannels(input as unknown as DemoRequest);
};
const send = async (input: PracticeSiteInput) => (await request("/channels/practice-site", input)) as PracticeSite;
const results = async () =>
	((await request("/channels/site-controller/events")) as ChannelEvents).items.map(
		({ result, reason }) => reason ?? result,
	);
const inLedger = async (id: string) => (await server.transport.snapshot(server.today())).state.reservations[id] ?? null;

beforeEach(() => void vi.useFakeTimers({ now: Date.parse("2026-12-24T08:00:00Z"), toFake: ["Date"] }));

describe("お試しの店のグルメサイト", () => {
	it("入れた予約は台帳に 1 件だけ現れ、2 回届いた分は «重複» として残る", async () => {
		const startMs = server.nowMs() + 2 * 3_600_000;
		const before = Object.keys((await server.transport.snapshot(server.today())).state.reservations).length;
		const site = await send({
			type: "book",
			startMs,
			partySize: 2,
			guestName: "見本 太郎",
			request: null,
			isSentTwice: true,
		} as PracticeSiteInput);
		const [booking] = site.bookings;
		expect(await inLedger(booking!.reservationId!)).toMatchObject({
			source: "site_controller",
			guestName: "見本 太郎",
			status: "confirmed",
			startMs,
		});
		const after = Object.keys((await server.transport.snapshot(server.today())).state.reservations).length;
		expect(after - before).toBe(1);
		expect(await results()).toEqual(["duplicate", "processed"]);
	});

	it("変更と取消は同じ予約に届き、古い版が後から来ても戻らない", async () => {
		const { bookings } = (await request("/channels/practice-site")) as PracticeSite;
		const { externalId, reservationId } = bookings[0]!;
		await send({ type: "change", externalId, partySize: 3, isOutOfOrder: true } as PracticeSiteInput);
		expect(await inLedger(reservationId!)).toMatchObject({ partySize: 3 });
		expect((await results()).slice(0, 2)).toEqual(["older_revision", "processed"]);
		await send({ type: "cancel", externalId } as PracticeSiteInput);
		expect(await inLedger(reservationId!)).toMatchObject({ status: "cancelled", cancelledBy: "media" });
	});
});
