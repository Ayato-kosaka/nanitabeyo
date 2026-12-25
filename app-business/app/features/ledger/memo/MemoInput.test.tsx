import { emptyDemoStore } from "@shared/domain/ledger/demo";
import { toInstant } from "@shared/domain/serviceDate";
import { act, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { useState } from "react";
import { beforeEach, expect, it, vi } from "vitest";
import { ApiError } from "../../../lib/api";
import { emptyDraft, type BookingDraft } from "../booking/draft";
import type { Alternative } from "../booking/placement";
import type { NewBooking } from "../booking/useNewBooking";
import { MemoInput } from "./MemoInput";
import { useBookingMemo } from "./useBookingMemo";

const server = vi.hoisted(() => ({
	recording: "off" as "off" | "sample" | "on",
	hasCompletion: false,
	transcribe: vi.fn<(recording: Blob) => Promise<string>>(),
	complete: vi.fn(),
}));
const line = vi.hoisted(() => ({ connection: "online" }));
vi.mock("./useMemoServer", () => ({ useMemoServer: () => server }));
vi.mock("../../../offline", () => ({ useSyncStatus: () => line }));

/** 2027-01-06（水）15:00。見本の店舗は 17:00〜23:00 */
const DAY = "2027-01-06";
const state = emptyDemoStore({ serviceDate: DAY });
const save = vi.fn(async () => "saved");
/** 空席の計算（useNewBooking）の結果 */
let seating: { seatedAt: string[]; placement: { alternatives: Alternative[] } };
let current: { date: string; draft: BookingDraft; booking: NewBooking };

function Screen({ draft: initial = {} }: { draft?: Partial<BookingDraft> }) {
	const [date, setDate] = useState(DAY);
	const [draft, setDraft] = useState<BookingDraft>({
		...emptyDraft({ partySize: 2, minute: 17 * 60, tableId: null }),
		...initial,
	});
	const { booking, memo } = useBookingMemo({
		date,
		setDate,
		// 通信の切断中は、開いたことの無い日の台帳が端末に無い
		day: line.connection !== "online" && date !== DAY ? { state: null, error: new Error("offline") } : { state },
		today: DAY,
		nowMs: toInstant(DAY, 15 * 60, "Asia/Tokyo").getTime(),
		guest: null,
		change: (patch: Partial<BookingDraft>) => setDraft((now) => ({ ...now, ...patch })),
		blockedReason: null,
		save,
		view: line.connection !== "online" && date !== DAY ? null : { state, draft, ...seating },
	} as unknown as NewBooking);
	current = { date, draft, booking };
	return <MemoInput memo={memo} booking={booking} />;
}
const press = (name: string | RegExp) => fireEvent.click(screen.getByRole("button", { name }));
const write = (text: string) => {
	if (!screen.queryByLabelText("メモ")) press("メモから入力");
	fireEvent.change(screen.getByLabelText("メモ"), { target: { value: text } });
	press("読み取って入力する");
};

beforeEach(() => {
	Object.assign(server, { recording: "off", hasCompletion: false });
	line.connection = "online";
	server.transcribe.mockReset();
	server.complete.mockReset();
	save.mockClear();
	seating = { seatedAt: ["t1"], placement: { alternatives: [] } };
});

it("メモの内容を入力欄に反映し、確信の低い項目を確認するまで登録できない", async () => {
	render(<Screen />);
	write("明日の7時半 大人4人子ども1人 鈴木様 090-0000-1234 窓側希望 折り返し不要");
	expect(current.date).toBe("2027-01-07");
	expect(current.draft).toMatchObject({
		minute: 19 * 60 + 30,
		partySize: 5,
		childCount: 1,
		name: "鈴木",
		phone: "090-0000-1234",
		guestRequest: "窓側希望",
		staffNote: "折り返し不要",
	});
	const pending = screen.getByRole("region", { name: "確認が必要な項目" });
	expect(within(pending).getAllByRole("listitem")).toHaveLength(1);
	expect(pending).toHaveTextContent("19:30");
	expect(pending).toHaveTextContent("午前・午後の記載がなく、営業時間に合わせました");
	expect(current.booking.blockedReason).toBe("確認が必要な項目が1件あります");
	expect(await current.booking.save()).toBeNull();
	expect(save).not.toHaveBeenCalled();

	press("時刻を確認済みにする");
	expect(screen.queryByRole("region", { name: "確認が必要な項目" })).toBeNull();
	expect(current.booking.blockedReason).toBeNull();
	expect(await current.booking.save()).toBe("saved");
});

it("読み取れなかった日時と人数は、入力欄の初期値のまま登録させない", () => {
	render(<Screen />);
	write("鈴木様");
	const pending = screen.getByRole("region", { name: "確認が必要な項目" });
	expect(within(pending).getAllByRole("listitem")).toHaveLength(3);
	expect(pending).toHaveTextContent("読み取れませんでした。入力欄の値：2名");
	// 入力欄で変更した項目は、確認済みとする
	act(() => current.booking.change({ partySize: 3 }));
	act(() => current.booking.setDate("2027-01-08"));
	expect(within(pending).getAllByRole("listitem")).toHaveLength(1);
	press("時刻を確認済みにする");
	expect(current.booking.blockedReason).toBeNull();
	expect(screen.getByText("メモに記載のない項目").nextSibling).toHaveTextContent("電話番号");
});

it("候補がある項目は、選ぶと入力欄が変わり確認済みになる", () => {
	render(<Screen />);
	write("明日19時か20時 4名 鈴木様");
	fireEvent.click(within(screen.getByRole("radiogroup", { name: "時刻の候補" })).getByText("20:00"));
	expect(current.draft.minute).toBe(20 * 60);
	expect(current.booking.blockedReason).toBeNull();
});

it("メモを書き足して読み直しても、担当者の修正と顧客のアレルギーを消さない", () => {
	render(<Screen draft={{ allergies: ["そば"] }} />);
	write("明日19時 4名 鈴木様 折り返し不要");
	act(() => current.booking.change({ name: "鈴木 一郎" }));
	write("明日19時 4名 鈴木様 折り返し不要 えびアレルギー 駐車場の案内");
	expect(current.draft.name).toBe("鈴木 一郎");
	expect(screen.getByText("入力した項目").nextSibling).toHaveTextContent("1月7日（木）・19:00・4名・鈴木 一郎 様");
	expect(current.draft.allergies).toEqual(["そば", "えび"]);
	expect(current.draft.staffNote).toBe("折り返し不要\n駐車場の案内");
	expect(screen.getByRole("region", { name: "確認が必要な項目" })).toHaveTextContent("必ずお客様に確認してください");
});

it("読み取れる項目が無ければ、そう表示する", () => {
	render(<Screen />);
	write("よろしくお願いします");
	expect(screen.getByRole("status")).toHaveTextContent("読み取れる項目がありませんでした");
});

it("補完の設定がある場合だけ、氏名と電話番号を伏せた文を送り、結果を要確認で反映する", async () => {
	server.complete.mockResolvedValue({ date: "2027-01-08", minute: 19 * 60 });
	render(<Screen />);
	write("鈴木様 4名 仕事の後");
	expect(server.complete).not.toHaveBeenCalled();
	server.hasCompletion = true;
	write("鈴木様 4名 仕事の後 090-0000-1234");
	expect(server.complete).toHaveBeenCalledOnce();
	expect(JSON.stringify(server.complete.mock.calls[0])).not.toMatch(/鈴木|0000/);
	await waitFor(() => expect(current.date).toBe("2027-01-08"));
	expect(current.draft.minute).toBe(19 * 60);
	expect(screen.getByRole("region", { name: "確認が必要な項目" })).toHaveTextContent("自動で補った値です");
});

it("補完の応答を待つ間に担当者が入力した項目と申し送りは、後から届いた値で書き換えない", async () => {
	let answer: (result: object) => void = () => {};
	server.complete.mockReturnValue(new Promise((resolve) => (answer = resolve)));
	server.hasCompletion = true;
	render(<Screen />);
	write("鈴木様 仕事の後 折り返し不要");
	act(() => current.booking.change({ partySize: 3 }));
	act(() => current.booking.change({ staffNote: "入口に近い席" }));
	await act(async () => answer({ date: "2027-01-08", minute: 19 * 60, partySize: 6 }));
	expect(current.date).toBe("2027-01-08");
	expect(current.draft).toMatchObject({ partySize: 3, minute: 19 * 60, staffNote: "入口に近い席" });
});

// ---- 録音 ----

class FakeRecorder {
	static last: FakeRecorder;
	static isTypeSupported = (type: string) => type === "audio/mp4";
	state = "inactive";
	ondataavailable: ((event: { data: Blob }) => void) | null = null;
	onstop: (() => void) | null = null;
	constructor() {
		FakeRecorder.last = this;
	}
	start() {
		this.state = "recording";
	}
	stop() {
		this.state = "inactive";
		this.ondataavailable?.({ data: new Blob(["voice"]) });
		this.onstop?.();
	}
}
const useMicrophone = (open: () => Promise<unknown>) => {
	vi.stubGlobal("MediaRecorder", FakeRecorder);
	vi.stubGlobal("navigator", { ...navigator, mediaDevices: { getUserMedia: open } });
};
const newTrack = () => ({ stop: vi.fn(), onended: null as (() => void) | null });
const streamOf = (track: ReturnType<typeof newTrack>) => ({ getTracks: () => [track] });

it("録音した内容を文章に変換して入力し、氏名と電話番号も確認の対象にする", async () => {
	const track = newTrack();
	useMicrophone(async () => streamOf(track));
	server.recording = "on";
	server.transcribe.mockResolvedValue("明日の19時に4名で鈴木様、電話番号は090-0000-1234です");
	render(<Screen />);
	press("メモから入力");
	press("録音する");
	await screen.findByText("録音中 0:00");
	press("録音を終了する");
	await waitFor(() => expect(current.draft.name).toBe("鈴木"));
	expect(server.transcribe.mock.calls[0]![0].type).toBe("audio/mp4");
	expect(track.stop).toHaveBeenCalled();
	expect(current.booking.blockedReason).toBe("確認が必要な項目が2件あります");
});

it.each([
	["denied", () => Promise.reject(new DOMException("", "NotAllowedError")), "マイクを使用できません"],
	["noMicrophone", () => Promise.reject(new DOMException("", "NotFoundError")), "マイクが見つかりません"],
])("マイクを使えない場合（%s）は、理由と文章での入力を案内する", async (_name, open, title) => {
	useMicrophone(open);
	server.recording = "on";
	render(<Screen />);
	press("メモから入力");
	press("録音する");
	expect(await screen.findByText(title)).toBeVisible();
	expect(screen.getByText(/メモを文章で入力してください/)).toBeVisible();
	write("明日19時 4名 鈴木様");
	expect(current.draft.name).toBe("鈴木");
});

it("録音の開始に失敗した場合は、マイクを止めて理由を表示する", async () => {
	const track = newTrack();
	useMicrophone(async () => streamOf(track));
	vi.stubGlobal(
		"MediaRecorder",
		class extends FakeRecorder {
			start() {
				throw new DOMException("failed", "NotSupportedError");
			}
		},
	);
	server.recording = "on";
	render(<Screen />);
	press("メモから入力");
	press("録音する");
	expect(await screen.findByText("この端末では録音できません")).toBeVisible();
	expect(track.stop).toHaveBeenCalled();
});

const record = async () => {
	press("録音する");
	await screen.findByText("録音中 0:00");
	press("録音を終了する");
};

it("聞き取れなかった場合と、録音の途中でマイクが切断された場合を表示する", async () => {
	const track = newTrack();
	useMicrophone(async () => streamOf(track));
	server.recording = "on";
	server.transcribe.mockResolvedValueOnce("  ").mockResolvedValueOnce("明日の19時に4名");
	render(<Screen />);
	press("メモから入力");
	await record();
	expect(await screen.findByText("音声を聞き取れませんでした")).toBeVisible();

	press("録音する");
	await screen.findByText("録音中 0:00");
	act(() => track.onended!());
	expect(await screen.findByText(/録音が途中で切断されました/)).toBeVisible();
	expect(current.draft.partySize).toBe(4);
});

it("送信中に通信が切断された録音は、再送信か削除を選べる。画面を閉じるとマイクを止める", async () => {
	const track = newTrack();
	useMicrophone(async () => streamOf(track));
	server.recording = "on";
	server.transcribe
		.mockRejectedValueOnce(new ApiError({ kind: "offline" }))
		.mockResolvedValueOnce("明日の19時に4名")
		.mockRejectedValueOnce(new ApiError({ kind: "offline" }));
	const view = render(<Screen />);
	press("メモから入力");
	await record();
	expect(await screen.findByText("録音を送信できませんでした")).toBeVisible();
	press("再送信する");
	await waitFor(() => expect(current.draft.partySize).toBe(4));

	await record();
	await screen.findByText("録音を送信できませんでした");
	press("録音を削除する");
	expect(screen.queryByText("録音を送信できませんでした")).toBeNull();

	press("録音する");
	await screen.findByText("録音中 0:00");
	track.stop.mockClear();
	view.unmount();
	expect(track.stop).toHaveBeenCalled();
	expect(server.transcribe).toHaveBeenCalledTimes(3);
});

it("接続が切れている間は録音できない理由を表示し、設定が無ければ録音のボタンを出さない", () => {
	server.recording = "on";
	line.connection = "line_down";
	const view = render(<Screen />);
	press("メモから入力");
	expect(screen.getByRole("button", { name: "録音する" })).toHaveAccessibleDescription(
		"インターネットに接続されていないため、録音は使えません",
	);
	write("明日19時 4名 鈴木様");
	expect(current.draft.name).toBe("鈴木");
	view.unmount();

	server.recording = "off";
	render(<Screen />);
	press("メモから入力");
	expect(screen.queryByRole("button", { name: "録音する" })).toBeNull();
});

it("空席が無ければ前後の時刻を読み取りの結果のすぐ下に示し、選んだ時刻は確認済みになる", () => {
	seating = { seatedAt: [], placement: { alternatives: [{ kind: "time", minute: 18 * 60 + 30 }] } };
	render(<Screen />);
	press("メモから入力");
	expect(screen.queryByText(/空席がありません/)).toBeNull();
	write("明日の7時 4名 鈴木様");
	const result = within(screen.getByTestId("memo-result"));
	expect(result.getByText("19:00に4名で登録できる空席がありません")).toBeVisible();
	fireEvent.click(result.getByRole("button", { name: "18:30" }));
	expect(current.draft.minute).toBe(18 * 60 + 30);
	expect(current.booking.blockedReason).toBeNull();
});

it("切断中に端末に台帳が無い日へ変わっても読み取りを続けられ、登録できない理由を表示する", () => {
	line.connection = "line_down";
	const view = render(<Screen draft={{ allergies: ["そば"] }} />);
	write("明日19時 4名 鈴木様");
	expect(screen.getByText("この日の台帳を読み込めないため、登録できません")).toBeVisible();
	write("明日19時 5名 鈴木様 えびアレルギー");
	expect(current.draft).toMatchObject({ partySize: 5, allergies: ["そば", "えび"] });
	line.connection = "online";
	view.rerender(<Screen />);
	expect(screen.queryByText("この日の台帳を読み込めないため、登録できません")).toBeNull();
	expect(current.draft).toMatchObject({ name: "鈴木", minute: 19 * 60, partySize: 5 });
});
