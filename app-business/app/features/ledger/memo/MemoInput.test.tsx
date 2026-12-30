import { emptyDemoStore } from "@shared/domain/ledger/demo";
import { toInstant } from "@shared/domain/serviceDate";
import { act, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { useState } from "react";
import { beforeEach, expect, it, vi } from "vitest";
import { ApiError } from "../../../lib/api";
import type { GuestMatch } from "../../../offline";
import { emptyDraft, guestPatch, type BookingDraft } from "../booking/draft";
import type { Alternative } from "../booking/placement";
import type { NewBooking } from "../booking/useNewBooking";
import { MemoInput } from "./MemoInput";
import { useBookingMemo } from "./useBookingMemo";
import type { MemoRecording } from "./useMemoServer";

const server = vi.hoisted(() => ({
	recording: "off" as MemoRecording,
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

function Screen({
	draft: initial = {},
	guest: selected = null,
}: {
	draft?: Partial<BookingDraft>;
	guest?: GuestMatch | null;
}) {
	const [date, setDate] = useState(DAY);
	const [guest, setGuest] = useState(selected);
	const [patch, setPatch] = useState<Partial<BookingDraft>>(() =>
		selected ? { ...initial, ...guestPatch(initial, selected) } : initial,
	);
	// 時刻の初期値は、日ごとに変わる（useNewBooking の picked）
	const draft = { ...emptyDraft({ partySize: 2, minute: (date === DAY ? 17 : 18) * 60, tableId: null }), ...patch };
	const { booking, memo } = useBookingMemo({
		date,
		setDate,
		// 通信の切断中は、開いたことの無い日の台帳が端末に無い
		day: line.connection !== "online" && date !== DAY ? { state: null, error: new Error("offline") } : { state },
		today: DAY,
		nowMs: toInstant(DAY, 15 * 60, "Asia/Tokyo").getTime(),
		guest,
		pickGuest: (next: GuestMatch | null) => {
			setGuest(next);
			setPatch((now) => ({ ...now, ...(next ? guestPatch(now, next) : { guestId: null, name: "" }) }));
		},
		change: (next: Partial<BookingDraft>) => setPatch((now) => ({ ...now, ...next })),
		blockedReason: null,
		save,
		view: line.connection !== "online" && date !== DAY ? null : { state, draft, ...seating },
	} as unknown as NewBooking);
	current = { date, draft, booking };
	return <MemoInput memo={memo} booking={booking} />;
}
const REGULAR: GuestMatch = {
	id: "g1",
	name: "鈴木 一郎",
	phoneE164: "+819000001234",
	phoneLast4: "1234",
	email: null,
	visitCount: 3,
	noShowCount: 0,
	lastVisitMs: null,
	allergies: ["そば"],
	tags: [],
	isVip: false,
	isBlocked: false,
	preferences: null,
	note: null,
};
const type = (text: string) => fireEvent.change(screen.getByLabelText("メモ"), { target: { value: text } });
const pendingItems = () => screen.queryByRole("region", { name: "確認が必要な項目" });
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
	await current.booking.save();
	expect(save).not.toHaveBeenCalled();

	press("時刻を確認済みにする");
	expect(screen.queryByRole("region", { name: "確認が必要な項目" })).toBeNull();
	expect(current.booking.blockedReason).toBeNull();
	expect(await current.booking.save()).toBe("saved");
});

it("要望か申し送りに入力した席とコースの記載を、「メモに記載のない項目」と表示しない", () => {
	render(<Screen />);
	for (const [text, shown] of [
		["明日19時 4名 鈴木様 窓側希望", "コース・アレルギー"],
		["明日19時 4名 鈴木様 個室不可", "コース・アレルギー・ご要望"],
		["明日19時 4名 鈴木様 コース未定", "席の希望・アレルギー・ご要望"],
		["明日19時 4名 鈴木様 折り返し不要", "コース・席の希望・アレルギー・ご要望"],
	] as const) {
		write(text);
		expect(screen.getByText("メモに記載のない項目").nextElementSibling?.textContent).toBe(`電話番号・${shown}`);
	}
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

// ---- 反映していないメモ ----

it("読み取った後に書き直したメモは、読み直すか、反映しないことを選ぶまで登録できない", async () => {
	render(<Screen />);
	write("明日19時 4名 鈴木様");
	expect(current.booking.blockedReason).toBeNull();
	type("明日19時 6名 鈴木様");
	expect(current.booking.blockedReason).toBe("メモの変更が入力欄に反映されていません");
	await current.booking.save();
	expect(save).not.toHaveBeenCalled();
	press("読み取って入力する");
	expect(current.draft.partySize).toBe(6);
	expect(await current.booking.save()).toBe("saved");

	type("明日19時 6名 鈴木様 領収書の宛名は当日");
	press("メモを反映しない");
	expect(current.booking.blockedReason).toBeNull();
	expect(current.draft.staffNote).toBe("");
	// 反映しないと選んだ後に書き足した文は、改めて選択する
	type("明日19時 7名 鈴木様");
	expect(current.booking.blockedReason).not.toBeNull();
});

it("一度も読み取っていないメモがある間も登録できない。メモを空にすれば登録できる", async () => {
	render(<Screen />);
	press("メモから入力");
	expect(current.booking.blockedReason).toBeNull();
	type("明日19時 4名 えびアレルギー");
	expect(current.booking.blockedReason).toBe("メモが入力欄に反映されていません");
	await current.booking.save();
	expect(save).not.toHaveBeenCalled();
	type("  ");
	expect(current.booking.blockedReason).toBeNull();
});

it("読み直して記載がなくなった項目は、前回のメモから入力した値を元に戻す", () => {
	render(<Screen draft={{ allergies: ["そば"], occasion: "誕生日" }} />);
	write("明日19時 4名 鈴木様 090-0000-1234 えびアレルギー 窓側希望 個室 折り返し不要");
	expect(current.draft).toMatchObject({
		phone: "090-0000-1234",
		allergies: ["そば", "えび"],
		guestRequest: "窓側希望",
	});
	expect(current.draft.seatTypeId).not.toBeNull();
	write("19時 佐藤様 かにアレルギー");
	expect(current.date).toBe(DAY);
	expect(current.draft).toMatchObject({
		partySize: 2,
		name: "佐藤",
		phone: "",
		allergies: ["そば", "かに"],
		guestRequest: "",
		seatTypeId: null,
		staffNote: "",
		occasion: "誕生日",
	});
	// 人数は、入力欄の初期値のまま登録させない
	expect(pendingItems()).toHaveTextContent("読み取れませんでした。入力欄の値：2名");
});

it("読み直して記載がなくなった項目でも、担当者が修正した値は残す", () => {
	render(<Screen />);
	write("明日19時 4名 鈴木様 090-0000-1234 窓側希望 えびアレルギー");
	act(() => current.booking.change({ phone: "090-0000-9999" }));
	act(() => current.booking.change({ guestRequest: "窓側の静かな席" }));
	act(() => current.booking.change({ allergies: ["えび", "かに"] }));
	write("明日19時 4名 鈴木様");
	expect(current.draft).toMatchObject({
		phone: "090-0000-9999",
		guestRequest: "窓側の静かな席",
		allergies: ["えび", "かに"],
	});
});

// ---- 確認 ----

it("確認済みにした値は、その後に日付を変更しても変わらない", () => {
	render(<Screen />);
	write("4名 鈴木様");
	expect(pendingItems()).toHaveTextContent("入力欄の値：17:00");
	press("時刻を確認済みにする");
	act(() => current.booking.setDate("2027-01-08"));
	expect(current.draft.minute).toBe(17 * 60);
});

it("選択中のお客様とメモの記載が異なる場合は、どちらを使用するか選択するまで登録できない", () => {
	render(<Screen guest={REGULAR} />);
	write("明日19時 4名 佐藤様 090-0000-5678");
	expect(current.draft).toMatchObject({ guestId: "g1", name: "鈴木 一郎", phone: "090-0000-1234" });
	expect(pendingItems()).toHaveTextContent("選択中のお客様の登録内容と異なります");
	expect(current.booking.blockedReason).toBe("確認が必要な項目が2件あります");
	fireEvent.click(within(screen.getByRole("radiogroup", { name: "電話番号の候補" })).getByText("090-0000-1234"));
	expect(current.draft).toMatchObject({ guestId: "g1", phone: "090-0000-1234" });
	// メモの氏名を使用する場合は、別のお客様の予約として登録する
	fireEvent.click(within(screen.getByRole("radiogroup", { name: "お名前の候補" })).getByText("佐藤 様"));
	expect(current.draft).toMatchObject({ guestId: null, name: "佐藤", phone: "090-0000-5678" });
	expect(current.booking.guest).toBeNull();
	// 選択を解除したお客様のアレルギーは、使用するか選択するまで登録できない
	expect(pendingItems()).toHaveTextContent("選択を解除したお客様の登録内容です");
	fireEvent.click(within(screen.getByRole("radiogroup", { name: "アレルギーの候補" })).getByText("使用しない"));
	expect(current.draft.allergies).toEqual([]);
	expect(current.booking.blockedReason).toBeNull();
	// 読み直して電話番号の記載がなくなれば、メモから入力した番号を残さない
	write("明日19時 4名 佐藤様");
	expect(current.draft).toMatchObject({ guestId: null, name: "佐藤", phone: "" });
});

it("別のお客様の予約として登録する場合に、選択を解除したお客様の電話番号を確認なしで残さない", () => {
	render(<Screen guest={REGULAR} />);
	write("明日19時 4名 佐藤様 そばアレルギー");
	press("アレルギーを確認済みにする");
	fireEvent.click(within(screen.getByRole("radiogroup", { name: "お名前の候補" })).getByText("佐藤 様"));
	fireEvent.click(within(screen.getByRole("radiogroup", { name: "電話番号の候補" })).getByText("使用しない"));
	expect(current.draft).toMatchObject({ guestId: null, name: "佐藤", phone: "", allergies: ["そば"] });
});

it("メモの電話番号を選択した後に、読み直して記載がなくなった場合は、登録済みの番号に戻す", () => {
	render(<Screen guest={REGULAR} />);
	write("明日19時 4名 鈴木様 090-0000-5678");
	fireEvent.click(within(screen.getByRole("radiogroup", { name: "電話番号の候補" })).getByText("090-0000-5678"));
	expect(current.draft).toMatchObject({ guestId: "g1", phone: "090-0000-5678" });
	write("明日19時 4名 鈴木様");
	expect(current.draft).toMatchObject({ guestId: "g1", phone: "090-0000-1234" });
	expect(pendingItems()).toBeNull();
});

it("コースと席のみの両方が記載されている場合に、席のみを選択できる", () => {
	const course = Object.values(state.courses).find(({ isActive }) => isActive)!;
	render(<Screen />);
	write(`明日19時 4名 鈴木様 ${course.name} 席のみ`);
	fireEvent.click(within(screen.getByRole("radiogroup", { name: "コースの候補" })).getByText("席のみ"));
	expect(current.draft.courses).toEqual([]);
	expect(current.booking.blockedReason).toBeNull();
});

it("確認済みにしても、担当者が選択した卓を変えない", () => {
	render(<Screen />);
	write("明日19時 4名 鈴木様 前回は個室");
	act(() => current.booking.change({ tableId: "t5" }));
	const pending = pendingItems();
	expect(pending).toHaveTextContent("席の希望");
	fireEvent.click(within(pending!).getByRole("button", { name: "席の希望を確認済みにする" }));
	expect(current.draft.tableId).toBe("t5");
});

it("選択中のお客様とメモの記載が一致する場合は、登録済みの氏名を使用し、確認を求めない", () => {
	render(<Screen guest={REGULAR} />);
	write("明日19時 4名 鈴木様 090-0000-1234");
	expect(pendingItems()).toBeNull();
	expect(current.draft).toMatchObject({ guestId: "g1", name: "鈴木 一郎" });
	expect(screen.getByText("入力した項目").nextSibling).toHaveTextContent("鈴木 一郎 様・090-0000-1234");
});

it("読み取った後にお客様を選択した場合も、電話番号の違いを確認する", () => {
	render(<Screen />);
	write("明日19時 4名 鈴木様 090-0000-5678");
	act(() => current.booking.pickGuest(REGULAR));
	expect(current.booking.blockedReason).toBe("確認が必要な項目が1件あります");
	fireEvent.click(within(screen.getByRole("radiogroup", { name: "電話番号の候補" })).getByText("090-0000-5678"));
	expect(current.draft).toMatchObject({ guestId: "g1", name: "鈴木 一郎", phone: "090-0000-5678" });
	// 選択を解除すると、メモの氏名に戻す
	act(() => current.booking.pickGuest(null));
	expect(current.draft).toMatchObject({ guestId: null, name: "鈴木", phone: "090-0000-5678" });
});

it("メモに「アレルギーなし」とあり、お客様に登録がある場合は、登録を残して確認を求める", () => {
	const view = render(<Screen guest={REGULAR} />);
	write("明日19時 4名 鈴木様 アレルギーなし");
	expect(pendingItems()).toHaveTextContent("入力欄にアレルギーがあります");
	expect(pendingItems()).toHaveTextContent("そば");
	press("アレルギーを確認済みにする");
	expect(current.draft.allergies).toEqual(["そば"]);
	view.unmount();

	render(<Screen />);
	write("明日19時 4名 鈴木様 アレルギーなし");
	expect(pendingItems()).toBeNull();
	expect(screen.getByText("入力した項目").nextSibling).toHaveTextContent("アレルギーなし");
	expect(current.draft).toMatchObject({ allergies: [], staffNote: "アレルギーなし" });
});

it("品名を特定できないアレルギーは、書かれた内容を入力し、確認を求める", () => {
	render(<Screen />);
	write("明日19時 4名 鈴木様 アレルギーあり");
	expect(pendingItems()).toHaveTextContent("品名を特定できません");
	expect(current.draft.allergies).toEqual(["アレルギーあり"]);
	press("アレルギーを確認済みにする");
	expect(current.draft.allergies).toEqual(["アレルギーあり"]);
	write("明日19時 4名 鈴木様 えび アナフィラキシーあり");
	expect(pendingItems()).toHaveTextContent("重い症状の記載があります");
});

it("予約の変更・キャンセルのメモは、新規の予約として登録することを確認する", () => {
	render(<Screen />);
	write("明日19時の鈴木様 4名 キャンセル");
	expect(pendingItems()).toHaveTextContent("予約のキャンセル");
	expect(pendingItems()).toHaveTextContent("台帳で該当の予約を開いて手続きしてください");
	expect(current.booking.blockedReason).not.toBeNull();
	press("新規の予約として登録する");
	expect(current.booking.blockedReason).toBeNull();
});

it("補完の応答を待つ間にお客様を選択した場合も、選択したお客様の情報を書き換えない", async () => {
	let answer: (result: object) => void = () => {};
	server.complete.mockReturnValue(new Promise((resolve) => (answer = resolve)));
	server.hasCompletion = true;
	render(<Screen />);
	write("鈴木様 090-0000-1234 仕事の後");
	act(() => current.booking.pickGuest(REGULAR));
	await act(async () => answer({ date: "2027-01-08", minute: 19 * 60, partySize: 4 }));
	expect(current.date).toBe("2027-01-08");
	expect(current.draft).toMatchObject({ guestId: "g1", name: "鈴木 一郎", phone: "090-0000-1234", partySize: 4 });
	expect(current.draft.allergies).toEqual(["そば"]);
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

it("録音中に入力した文と選択したお客様を、録音の終了後も保持する", async () => {
	useMicrophone(async () => streamOf(newTrack()));
	server.recording = "on";
	server.transcribe.mockResolvedValue("明日の19時に4名で佐藤様");
	render(<Screen />);
	press("メモから入力");
	press("録音する");
	await screen.findByText("録音中 0:00");
	type("窓側希望");
	act(() => current.booking.pickGuest(REGULAR));
	press("録音を終了する");
	await waitFor(() => expect(current.draft.partySize).toBe(4));
	expect(screen.getByLabelText("メモ")).toHaveValue("窓側希望\n明日の19時に4名で佐藤様");
	expect(current.draft).toMatchObject({ guestId: "g1", name: "鈴木 一郎", guestRequest: "窓側希望" });
});

it("録音中・変換中・送信できていない録音がある間は、登録できない", async () => {
	let answer: (text: string) => void = () => {};
	useMicrophone(async () => streamOf(newTrack()));
	server.recording = "on";
	server.transcribe
		.mockReturnValueOnce(new Promise((resolve) => (answer = resolve)))
		.mockRejectedValueOnce(new ApiError({ kind: "offline" }));
	render(<Screen />);
	press("メモから入力");
	press("録音する");
	await screen.findByText("録音中 0:00");
	expect(current.booking.blockedReason).toBe("録音の内容が入力欄に反映されていません");
	press("録音を終了する");
	await screen.findByText("録音を文字に変換しています");
	await current.booking.save();
	expect(save).not.toHaveBeenCalled();
	await act(async () => answer("明日の19時に4名"));
	expect(current.booking.blockedReason).toBeNull();

	await record();
	await screen.findByText("録音を送信できませんでした");
	expect(current.booking.blockedReason).toBe("録音の内容が入力欄に反映されていません");
	press("録音を削除する");
	expect(current.booking.blockedReason).toBeNull();
});

it("録音の設定を取得できていない間は、録音を使えない理由を表示する", () => {
	server.recording = "unknown";
	line.connection = "line_down";
	const view = render(<Screen />);
	press("メモから入力");
	expect(screen.getByRole("button", { name: "録音する" })).toHaveAccessibleDescription(
		"インターネットに接続されていないため、録音は使えません",
	);
	line.connection = "online";
	view.rerender(<Screen />);
	expect(screen.getByRole("button", { name: "録音する" })).toHaveAccessibleDescription(
		"録音の設定を取得できないため、録音は使えません",
	);
});
