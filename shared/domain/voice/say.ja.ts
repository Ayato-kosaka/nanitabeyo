/**
 * #2194 電話の受け答えの文（日本語が正本）。
 *
 * 【設計】
 * - 客に聞かせる文は全部ここにある。会話の順番（dialogue.ts）にも、音声モデルの道具の返事（tools.ts）にも
 *   文を直に書かない。言葉づかいの直しと、ほかの言語を足すときに、直す場所が 1 つで済む。
 * - 1 回に 2 文まで・約 60 字まで。例外は冒頭の告知と復唱だけ。
 * - «お取りしました» は、台帳が確定と答えた後の文にしか入れない。
 * - «店の者からご連絡します» は約束なので、伝言を残せた後にだけ言う。理由の文（systemDown など）には入れない。
 */
import type { RejectReason, ServicePeriod } from "../availability";
import { lastFour, spokenDigits } from "./hearContact";
import {
	EMPTY,
	dateTimeWords,
	dateWords,
	digitWords,
	eitherWords,
	joinSpoken,
	partyWords,
	phoneWords,
	say,
	timeWords,
	weekdayWords,
} from "./reading";
import type { IdentityGap } from "./identity";
import type { BookingSnapshot, ReadbackKind, SlotOffer, Spoken, VoiceStore } from "./types";

const plain = (text: string): Spoken => ({ text, speech: text });

const storeName = (store: Pick<VoiceStore, "name" | "nameReading">): Spoken => ({
	text: store.name,
	speech: store.nameReading ?? store.name,
});

function guestWords(name: string): Spoken {
	return plain(`${name}様`);
}

const courseName = (store: VoiceStore, id: string) => store.courses.find((course) => course.id === id)?.name ?? "";
const seatName = (store: VoiceStore, id: string) => store.seatTypes.find((seat) => seat.id === id)?.name ?? "";

/** 予約の中身。復唱はここからしか作らない */
function bookingWords(b: BookingSnapshot, store: VoiceStore): Spoken {
	return joinSpoken(
		[
			dateTimeWords(b.serviceDate, b.minute),
			partyWords(b.partySize, b.childCount),
			b.seatTypeId === null ? EMPTY : plain(seatName(store, b.seatTypeId)),
			b.courseId === null ? EMPTY : plain(courseName(store, b.courseId)),
		],
		"、",
	);
}

function contactWords(b: BookingSnapshot, readsAllDigits: boolean): Spoken {
	const digits = spokenDigits(b.guestPhoneE164);
	const phone = readsAllDigits
		? say`お電話番号は${phoneWords(digits)}`
		: say`ご連絡先は下4桁、${digitWords(lastFour(b.guestPhoneE164))}`;
	return b.guestName === null ? phone : say`お名前は${guestWords(b.guestName)}、${phone}`;
}

/**
 * 復唱の文。
 *
 * 変更は «前 → 後» の両方を、取消は «何を消すか» を言う。readsAllDigits は、番号をまだその場で
 * 確かめていないとき（ひと息で全部言われたとき）に全桁を読む。
 */
export function readbackWords(input: {
	kind: ReadbackKind;
	snapshot: BookingSnapshot;
	before: BookingSnapshot | null;
	store: VoiceStore;
	readsAllDigits: boolean;
}): Spoken {
	const { kind, snapshot, before, store, readsAllDigits } = input;
	if (kind === "cancel") {
		const policy = store.cancelPolicy ? plain(store.cancelPolicy) : EMPTY;
		return say`${policy}${bookingWords(snapshot, store)}のご予約を取り消します。よろしいですか。`;
	}
	// 変更で控えから外すアレルギーは、黙って消さない
	const dropped = (before?.allergies ?? []).filter((item) => !snapshot.allergies.includes(item));
	const extras = joinSpoken([
		dropped.length > 0 ? plain(`アレルギーの「${dropped.join("、")}」は、控えから外します。`) : EMPTY,
		snapshot.allergies.length > 0 ? plain(`アレルギーは「${snapshot.allergies.join("、")}」と控えました。`) : EMPTY,
		snapshot.request !== null ? plain(`ご希望は「${snapshot.request}」と店に伝えます。`) : EMPTY,
	]);
	if (kind === "change" && before) {
		return say`復唱いたします。${bookingWords(before, store)}のご予約を、${bookingWords(snapshot, store)}に変更します。${contactWords(snapshot, readsAllDigits)}。${extras}こちらでよろしいですか。`;
	}
	const ending =
		store.confirmMode === "request" ? "こちらで店に申し込んでよろしいですか。" : "こちらでお取りしてよろしいですか。";
	return say`復唱いたします。${bookingWords(snapshot, store)}、${contactWords(snapshot, readsAllDigits)}。${extras}${ending}`;
}

/** 受付時間の案内。«夕方の5時から夜の9時半まで» */
function periodWords(periods: readonly ServicePeriod[]): Spoken {
	const words = [...periods]
		.sort((a, b) => a.startMinute - b.startMinute)
		.map((p) => say`${timeWords(p.startMinute)}から${timeWords(p.lastEntryMinute)}まで`);
	return joinSpoken(words, "、");
}

function offerWords(offers: readonly SlotOffer[], asked: SlotOffer, store: VoiceStore): Spoken {
	return eitherWords(
		offers.map((offer) => {
			const isSameDay = offer.serviceDate === asked.serviceDate;
			const time = isSameDay ? timeWords(offer.minute) : dateTimeWords(offer.serviceDate, offer.minute);
			const isOtherSeat = offer.seatTypeId !== asked.seatTypeId && offer.seatTypeId !== null;
			return isOtherSeat ? say`${time}の${seatName(store, offer.seatTypeId!)}` : time;
		}),
	);
}

export type RestatedFacts = {
	date?: string;
	minute?: number;
	party?: { partySize: number; childCount: number | null };
	seat?: string;
	course?: string | null;
	name?: string;
};

export const JA = {
	/** 設定の画面でも、保存する前のあいさつを聞けるように、要る項目だけを受け取る */
	greeting: (store: Pick<VoiceStore, "name" | "nameReading" | "isRecording" | "greetingExtra">): Spoken =>
		say`お電話ありがとうございます。${storeName(store)}です。AIが承ります。${
			store.isRecording ? "内容の確認のため、通話を録音しています。" : "内容の確認のため、お話を文字で記録しています。"
		}${store.greetingExtra ?? ""}ご用件をどうぞ。`,

	// ---- 言い直し ----
	/** 受け取ったことを短く言い返す。日付は必ず曜日つき */
	restate: (facts: RestatedFacts, store: VoiceStore): Spoken => {
		const words = joinSpoken(
			[
				facts.date === undefined
					? EMPTY
					: facts.minute === undefined
						? dateWords(facts.date)
						: dateTimeWords(facts.date, facts.minute),
				facts.date === undefined && facts.minute !== undefined ? timeWords(facts.minute) : EMPTY,
				facts.party ? partyWords(facts.party.partySize, facts.party.childCount) : EMPTY,
				facts.seat === undefined ? EMPTY : plain(seatName(store, facts.seat)),
				facts.course === undefined
					? EMPTY
					: plain(facts.course === null ? "お席だけ" : courseName(store, facts.course)),
				facts.name === undefined ? EMPTY : guestWords(facts.name),
			],
			"、",
		);
		return words.text === "" ? EMPTY : say`${words}ですね。`;
	},
	rangeParty: (partySize: number): Spoken =>
		say`${partyWords(partySize, null)}でお席を見ます。人数は後で変えられます。`,
	noted: plain("店に申し伝えます。ご用意できるかは、お約束できません。"),
	allergyNoted: (items: readonly string[]): Spoken =>
		plain(`「${items.join("、")}」と控えました。ご予約が決まりましたら、対応できるかを店の者からご連絡します。`),
	allergyUnsure: plain("かしこまりました。アレルギーは確認中と、店に伝えます。"),
	takeYourTime: plain("はい、お待ちしております。"),

	// ---- 聞く ----
	askPurpose: plain("ご予約でしょうか。ご用件をどうぞ。"),
	askDate: plain("ご希望のお日にちをどうぞ。"),
	askDateTime: plain("ご希望のお日にちとお時間、人数をどうぞ。"),
	askTime: plain("何時がよろしいですか。"),
	askParty: plain("何名様でしょうか。"),
	askChildren: plain("そのうち、お子さまはいらっしゃいますか。"),
	askChildCount: plain("お子さまは何名様ですか。"),
	askSeat: (store: VoiceStore): Spoken =>
		plain(`お席は${store.seatTypes.map((s) => s.name).join("、")}がございます。ご希望はありますか。`),
	askCourse: (store: VoiceStore, isRequired: boolean): Spoken =>
		plain(
			`${store.courses.map((c) => c.name).join("と、")}${isRequired ? "がございます。どちらになさいますか。" : "、お席だけのご予約がございます。どちらになさいますか。"}`,
		),
	askName: plain("お名前をお願いします。"),
	askPhone: plain("お電話番号を、市外局番からお願いします。"),
	askAllergies: plain("アレルギーはございますか。"),
	askAllergyItems: plain("召し上がれないものを教えてください。"),
	askCallerPhone: (e164: string): Spoken =>
		say`おかけの番号、下4桁${digitWords(lastFour(e164))}にご連絡してよろしいですか。`,

	// ---- 確かめる ----
	checkDate: (date: string): Spoken => say`${dateWords(date)}でよろしいですか。`,
	chooseDate: (dates: readonly string[], isMismatch: boolean): Spoken =>
		isMismatch
			? say`${dateWords(dates[0])}です。${eitherWords(dates.map(dateWords))}、どちらでしょうか。`
			: say`${eitherWords(dates.map(dateWords))}、どちらでしょうか。`,
	narrowDate: plain("何月何日がよろしいですか。"),
	checkTime: (minute: number): Spoken => say`${timeWords(minute)}でよろしいですか。`,
	chooseTime: (minutes: readonly number[]): Spoken =>
		say`${eitherWords(minutes.map(timeWords))}、どちらになさいますか。`,
	/** childCount が null なら、全部の人数だけを確かめる */
	checkParty: (partySize: number, childCount: number | null): Spoken =>
		childCount === null
			? say`お話しの方も入れて、全部で${partyWords(partySize, null)}でよろしいですか。`
			: say`お子さまを入れて、全部で${partyWords(partySize, null)}、うちお子さま${partyWords(childCount, null)}でよろしいですか。`,
	checkCourse: (store: VoiceStore, id: string): Spoken => plain(`${courseName(store, id)}でよろしいですか。`),
	chooseCourse: (store: VoiceStore, ids: readonly string[]): Spoken =>
		plain(`${ids.map((id) => courseName(store, id)).join("と、")}、どちらになさいますか。`),
	checkName: (name: string): Spoken => say`${guestWords(name)}でよろしいですか。`,
	checkPhone: (e164: string): Spoken => say`${phoneWords(spokenDigits(e164))}、でよろしいですか。`,
	yesOrNo: plain("恐れ入ります。よろしければ「はい」、違うところがあれば教えてください。"),
	whatIsWrong: plain("失礼しました。どこが違いますか。"),

	// ---- 受けられない ----
	pastDate: plain("その日はもう過ぎています。お日にちをもう一度お願いします。"),
	noSuchDate: plain("そのお日にちは暦にございません。もう一度お願いします。"),
	tooFar: (lastDate: string): Spoken =>
		say`ご予約は${dateWords(lastDate)}までお受けしています。その前のお日にちはいかがですか。`,
	closedDay: (date: string, near: readonly string[]): Spoken =>
		near.length === 0
			? say`${dateWords(date)}はお休みです。ほかのお日にちはいかがですか。`
			: say`${dateWords(date)}はお休みです。${eitherWords(near.map(dateWords))}はいかがですか。`,
	/** 日付も言う。日付のほうが聞き違いなら、客がここで気づける */
	outsideHours: (date: string, periods: readonly ServicePeriod[]): Spoken =>
		say`${dateWords(date)}の受付は、${periodWords(periods)}です。何時がよろしいですか。`,
	lastEntry: (minute: number): Spoken =>
		say`最終のご入店は${timeWords(minute)}です。${timeWords(minute)}でよろしいですか。`,
	fullWithOffers: (offers: readonly SlotOffer[], asked: SlotOffer, store: VoiceStore): Spoken =>
		say`${timeWords(asked.minute)}は満席です。${offerWords(offers, asked, store)}でしたらご用意できます。いかがなさいますか。`,
	lostSlot: (offers: readonly SlotOffer[], asked: SlotOffer, store: VoiceStore): Spoken =>
		say`申し訳ございません。${timeWords(asked.minute)}のお席が、いま埋まりました。${offerWords(offers, asked, store)}でしたらご用意できます。`,
	fullNoOffer: (date: string): Spoken => say`${dateWords(date)}の前後は満席です。キャンセル待ちになさいますか。`,
	askOtherOrWaitlist: plain("ほかのお日にちかお時間を伺えます。キャンセル待ちもできますが、いかがなさいますか。"),
	courseRefused: plain(
		"そのコースは、このお日にちではお受けできません。別のコースか、お席だけのご予約はいかがですか。",
	),
	receptionStopped: plain("ただいま、お電話でのご予約の受付を止めております。"),

	phoneTooShort: plain("番号の桁が足りないようです。もう一度、最初からお願いします。"),
	phoneTooLong: plain("番号の桁が多いようです。もう一度、最初からお願いします。"),
	phoneBadPrefix: plain("番号は、市外局番か0から始まる番号でお願いします。"),
	nameSkipped: plain("お名前は、お電話番号でお探しできるようにします。"),

	// ---- 確定 ----
	booked: (b: BookingSnapshot, code: string): Spoken =>
		say`お取りしました。${dateTimeWords(b.serviceDate, b.minute)}、${partyWords(b.partySize, b.childCount)}です。ご予約番号は${codeWords(code)}です。`,
	requested: (b: BookingSnapshot): Spoken =>
		say`${dateTimeWords(b.serviceDate, b.minute)}のお申し込みを承りました。店から確定のご連絡をします。まだ確定ではございません。`,
	changed: (b: BookingSnapshot): Spoken =>
		say`${dateTimeWords(b.serviceDate, b.minute)}、${partyWords(b.partySize, b.childCount)}に変更しました。`,
	changeRequested: plain("変更のお申し込みを承りました。店から確定のご連絡をします。それまでは元のご予約のままです。"),
	cancelled: plain("ご予約を取り消しました。"),
	cancelRequested: plain("取り消しのご希望を承りました。店からご連絡します。それまで、ご予約は残っています。"),
	/** AI が、書けていない予約を «お取りしました» と言ってしまったときの訂正 */
	notBookedYet: plain("失礼いたしました。ご予約は、まだ確定しておりません。"),
	notChangedYet: plain("失礼いたしました。ご予約は、まだ元のままです。"),
	notCancelledYet: plain("失礼いたしました。お取り消しは、まだ済んでおりません。"),
	dryRun: plain("お試しのため、予約は作っていません。本番ではここで確定します。"),
	/** 店への伝言が残せたときだけ言う */
	unconfirmed: plain("確定できたか確かめられませんでした。店から必ずご連絡します。もう一度のお電話は要りません。"),
	/** 伝言も残せなかった。店から連絡が行くとは約束できない */
	unconfirmedAlone: plain(
		"申し訳ございません。確定できたか確かめられませんでした。恐れ入りますが、後ほどお電話で、ご予約をお確かめください。",
	),
	stillUnconfirmed: plain("先ほどのお手続きの結果を、まだ確かめられていません。"),
	anythingElse: plain("ほかにご用件はございますか。"),
	goodbye: plain("お電話ありがとうございました。失礼いたします。"),
	keptAsIs: plain("元のご予約は、そのまま残っています。"),

	// ---- 変更・取消 ----
	askIdentity: (gaps: readonly IdentityGap[]): Spoken => {
		if (gaps.length === 0 || gaps.includes("date_or_name")) return plain("ご予約のお日にちか、お名前をお願いします。");
		if (gaps.length === 3) return JA.askIdentityAll;
		const names = { phone: "お電話番号", date: "お日にち", name: "お名前", date_or_name: "" };
		return plain(`ご予約の${gaps.map((gap) => names[gap]).join("と")}もお願いします。`);
	},
	askIdentityAll: plain("ご予約番号をお願いします。無ければ、ご予約のお電話番号とお日にち、お名前をお願いします。"),
	askWhichBooking: plain("ご予約が複数ございます。変更や取消をなさる、お日にちとお時間をお願いします。"),
	identityFailed: plain("その内容では、ご予約を確かめられませんでした。もう一度お願いします。"),
	identityLocked: plain("ご予約を確かめられませんでした。"),
	askChangeOrCancel: plain("ご予約の変更でしょうか、お取り消しでしょうか。"),
	askChange: plain("どのように変更なさいますか。"),
	nothingChanged: plain("いまのご予約と同じ内容です。どこを変更なさいますか。"),
	changeNotAccepted: plain("変更は、店の者が承ります。"),
	cancelNotAccepted: plain("取消は、店の者が承ります。"),
	deadlinePassed: plain("お電話での受付の締切を過ぎています。店の者が承ります。"),
	alreadyChanged: plain("ご予約の内容が、先ほど店で変わりました。"),
	askDuplicate: plain("同じお日にちに、このお電話番号でのご予約がございます。追加のご予約ですか、それとも変更ですか。"),

	// ---- キャンセル待ち・伝言・転送 ----
	waitlisted: (date: string, partySize: number): Spoken =>
		say`${dateWords(date)}、${partyWords(partySize, null)}でキャンセル待ちを承りました。空きが出ましたら、店からご連絡します。`,
	transferring: plain("店の者におつなぎします。少々お待ちください。"),
	noAnswer: plain("ただいま店の者が出られません。"),
	askMessage: plain("お名前とご用件をお話しください。店の者に伝えます。"),
	askMessagePhone: plain("折り返しのお電話番号をお願いします。"),
	messageTaken: plain("承りました。店の者からご連絡します。"),
	/** 折り返し先が分からないので、«ご連絡します» とは言えない */
	messageTakenWithoutPhone: plain(
		"ご用件は店の者に伝えます。折り返し先が伺えませんでしたので、恐れ入りますが、後ほどもう一度お電話ください。",
	),
	whichPurpose: plain("新しいご予約ですか、それとも先ほどのご予約の変更ですか。"),
	largeParty: plain("その人数は、店の者が承ります。"),
	lastMinute: plain("お時間が近いので、店の者が承ります。"),
	severeAllergy: plain("大切なことですので、店の者が承ります。"),
	askLateMinutes: plain("何分ほど遅れますか。"),
	lateNoted: (minutes: number | null): Spoken =>
		minutes === null
			? plain("遅れるとのこと、店に伝えます。お気をつけてお越しください。")
			: say`${minutes}分ほど遅れると、店に伝えます。お気をつけてお越しください。`,
	askSales: plain("御社名とご用件をお願いします。店の者に申し伝えます。"),
	salesTaken: plain("店の者に申し伝えます。失礼いたします。"),

	// ---- 質問 ----
	hours: (
		days: readonly { weekdays: readonly number[]; periods: readonly ServicePeriod[] }[],
		closed: readonly number[],
	): Spoken => {
		const open = days.map(
			({ weekdays, periods }) =>
				say`${weekdays.length === 7 ? "毎日、" : say`${daysWords(weekdays)}は`}${periodWords(periods)}`,
		);
		const rest = closed.length === 0 ? EMPTY : say`定休日は${joinSpoken(closed.map(weekdayWords), "、")}です。`;
		return say`受付は、${joinSpoken(open, "。")}です。${rest}`;
	},
	/** 質問を店への伝言に残せたときだけ言う */
	unknownFact: plain("そちらは、店の者からお答えします。"),
	unknownFactAlone: plain("申し訳ございません。そちらは、こちらでは分かりかねます。"),
	bookToo: plain("ご予約もなさいますか。"),
	available: (offer: SlotOffer, partySize: number): Spoken =>
		say`${dateTimeWords(offer.serviceDate, offer.minute)}、${partyWords(partySize, null)}のお席はございます。お取りしますか。`,
	iAmAi: plain("AIが承っています。店の者をご希望でしたら、おっしゃってください。"),
	onlyBookings: plain("ご予約とお店のご案内だけ承っています。ご用件をどうぞ。"),
	wrongNumber: plain("お電話のかけ間違いでございますね。失礼いたします。"),
	thisShop: (store: Pick<VoiceStore, "name" | "nameReading">): Spoken =>
		say`こちらは、${storeName(store)}です。ご用件をどうぞ。`,
	complaint: plain("ご不便をおかけし、申し訳ございません。"),
	abuseWarning: plain("恐れ入りますが、そのようなお話は承れません。"),
	abuseEnd: plain("これ以上の対応はいたしかねます。失礼いたします。"),
	recordingEnd: plain("失礼いたします。"),
	english: plain("I'm sorry, I can only speak Japanese. Please hold."),

	// ---- 聞き取れない ----
	again: plain("恐れ入ります、もう一度お願いします。"),
	againDate: plain("恐れ入ります。「1月9日」のように、月と日でお願いします。"),
	againTime: (options: readonly number[]): Spoken =>
		options.length === 0
			? plain("恐れ入ります。「夜の7時」のようにお願いします。")
			: say`${eitherWords(options.map(timeWords))}、どちらでしょうか。`,
	againParty: plain("恐れ入ります。「4人」のように、人数だけお願いします。"),
	noVoice: plain("お声が届いていないようです。"),
	noVoiceEnd: plain("お声が聞こえないため、いったん失礼します。またお電話ください。"),
	readbackAgain: plain("恐れ入ります、最後まで確認させてください。"),
	/** 復唱の後の一言が読み取れなかった。«はい» だけを促すと、直したかったことが消える */
	readbackOnceMore: plain("恐れ入ります、もう一度確認いたします。違うところで、止めてください。"),
	abandonedDraft: plain("承知しました。いまのご予約は、お取りせずに終えます。"),
	messageFailed: plain("申し訳ございません。ただいま伝言をお受けできません。恐れ入りますが、またお電話ください。"),
	tooLong: plain("長くなりましたので、店の者が承ります。"),
	/** 通話の長さの上限。つなげる人がいないとき */
	tooLongNoted: plain("お話が長くなりましたので、いったん失礼します。店の者からご連絡します。"),
	tooLongAlone: plain("お話が長くなりましたので、いったん失礼します。恐れ入りますが、またお電話ください。"),
	/** 店の人につなごうとしたが、出なかった。伝言は、つなぐ前に残してある */
	noAnswerNoted: plain("ただいま店の者が出られません。お電話をいただいたことを、店の者に伝えます。失礼いたします。"),
	/** AI が使えず、つなげる人もいない */
	cannotTakeCall: plain("お電話ありがとうございます。ただいま電話に出られません。恐れ入りますが、またお電話ください。"),
	systemDown: plain("申し訳ございません。ただいま予約の台帳を確かめられません。"),
};

/** 予約の «ご希望» に入れる言葉。復唱でも読み上げる */
export const NOTES = {
	allergyUnsure: "アレルギーは確認中",
	avoidsSeat: (store: VoiceStore, ids: readonly string[]): string =>
		`${ids.map((id) => seatName(store, id)).join("と")}は避けたい`,
};

/** 足りない項目を聞く文。規則の会話も、音声モデルに渡す «次に言う文» も、これを使う */
export function itemQuestion(
	item: "date" | "time" | "party" | "children" | "seat" | "course" | "name" | "phone" | "allergies",
	call: { callerPhoneE164: string | null },
	store: VoiceStore,
): Spoken {
	switch (item) {
		case "date":
			return JA.askDate;
		case "time":
			return JA.askTime;
		case "party":
			return JA.askParty;
		case "children":
			return JA.askChildren;
		case "seat":
			return JA.askSeat(store);
		case "course":
			return JA.askCourse(store, store.ask.course === "required");
		case "name":
			return JA.askName;
		case "phone":
			return call.callerPhoneE164 === null ? JA.askPhone : JA.askCallerPhone(call.callerPhoneE164);
		case "allergies":
			return JA.askAllergies;
	}
}

/** 月曜から順に並んだ曜日。3 日以上続くところは «火曜日から金曜日»。電話で 7 つ並べて聞かせない */
function daysWords(weekdays: readonly number[]): Spoken {
	const runs: number[][] = [];
	for (const weekday of weekdays) {
		const run = runs.at(-1);
		if (run && (run.at(-1)! + 1) % 7 === weekday) run.push(weekday);
		else runs.push([weekday]);
	}
	const words = runs.flatMap((run) =>
		run.length < 3 ? run.map(weekdayWords) : [say`${weekdayWords(run[0]!)}から${weekdayWords(run.at(-1)!)}`],
	);
	return joinSpoken(words, "、");
}

/** 曜日ごとの受付時間と定休日。同じ時間の曜日はまとめる */
export function hoursWords(store: VoiceStore): Spoken {
	const groups: { weekdays: number[]; periods: ServicePeriod[]; key: string }[] = [];
	const closed: number[] = [];
	for (const weekday of [1, 2, 3, 4, 5, 6, 0]) {
		const periods = store.periods.filter((p) => p.isWebOpen && p.daysOfWeek.includes(weekday));
		if (periods.length === 0) {
			closed.push(weekday);
			continue;
		}
		const key = periods.map((p) => p.id).join();
		const same = groups.find((g) => g.key === key);
		if (same) same.weekdays.push(weekday);
		else groups.push({ weekdays: [weekday], periods, key });
	}
	return JA.hours(groups, closed);
}

function codeWords(code: string): Spoken {
	return { text: code, speech: [...code].map((c) => (/\d/.test(c) ? digitWords(c).speech : c)).join("、") };
}

/** 枠が取れない理由のうち、客に «満席» と伝えるもの。店の内側の決まり（上限の数など）は言わない */
export function isFullReason(reason: RejectReason): boolean {
	return [
		"full",
		"no_table_for_party",
		"arrival_limit",
		"concurrent_limit",
		"early_min_party",
		"private_hire",
		"private_hire_conflict",
		"kept_for_store",
	].includes(reason);
}
