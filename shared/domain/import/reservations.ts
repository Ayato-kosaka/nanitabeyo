/**
 * #2194 予約の表を読む。この先の予約と、過去の予約で決まりが違う。
 *
 * 【設計】
 * - この先の予約は «確定» として入れる。客へは何も送らない（送らないのは書く側の責任。二重の «予約確定» は事故）。
 * - 過去の予約は履歴。状態が書いていなければ «来店した» とみなす。
 * - 日付と時刻から «営業日» を決めるのは serviceDate.ts。25:30 は前の日の営業、暦の 1:30 も前の日の営業になる。
 * - 卓・コースは店の一覧と名前で突き合わせ、無いものは名前のまま残す。卓が決まらない予約は «未配置» に入る。
 */
import { toInstant, toServiceTime } from "../serviceDate";
import { parseCount, parseList, parseParty, parsePrice } from "./amounts";
import type { ColumnMap } from "./columns";
import { convertRows, type RowEdits, type RowReader } from "./convert";
import { parseDate, parseDuration, parseTime, parseTimeRanges, parseTimeSpan, type DateOptions } from "./dateTime";
import { columnDateOrder } from "./guests";
import type { ImportRow, NoteCode } from "./notes";
import { parsePersonFields } from "./personFields";
import type { ImportTable } from "./read";
import { parseStatus, type ImportedStatus } from "./status";
import { nameKey, nfkc, shortHash, splitItems } from "./text";

export type ReservationImportKind = "future_reservations" | "past_reservations";

export type ImportedCourse = { courseId: string | null; name: string; quantity: number; unitAmount: number | null };

/** `booking.reservations` に入れる値。source は必ず `import` で入れる */
export type ImportedReservation = {
	/** 元の台帳の予約番号。無いときは key から作った印を external_id に使う（同じ予約を 2 回作らないため） */
	externalId: string;
	serviceDate: string;
	/** 営業日の 0:00 からの分 */
	startMinute: number;
	startMs: number;
	/** 書いていなければ null。店の «人数ごとの席の時間» で決める */
	durationMinutes: number | null;
	partySize: number;
	childCount: number;
	status: Exclude<ImportedStatus, "requested" | "seated">;
	guestName: string | null;
	guestNameKana: string | null;
	guestCompany: string | null;
	guestPhoneE164: string | null;
	guestEmail: string | null;
	allergies: readonly string[];
	guestRequest: string | null;
	staffNote: string | null;
	occasion: string | null;
	tags: readonly string[];
	courses: readonly ImportedCourse[];
	tableIds: readonly string[];
	/** 元の台帳の経路の言葉（«電話» «店頭»）。分析で «取り込んだ分» の内訳に使う */
	sourceMedia: string | null;
	billAmount: number | null;
	receivedAtMs: number | null;
};

export type ReservationConvertOptions = {
	kind: ReservationImportKind;
	/** いま（エポックミリ秒）。過ぎた予約・この先の予約を分ける */
	nowMs: number;
	timeZone: string;
	/** 営業日が切り替わる時刻。29 なら翌 5:00（booking.store_settings.day_end_hour） */
	dayEndHour: number;
	/** 過去の予約に時刻が無いときに入れる分（多くの店で夜の始まり）。null なら、時刻の無い行は入れない */
	defaultStartMinute?: number | null;
	areaCode?: string | null;
	courses?: readonly { id: string; name: string }[];
	tables?: readonly { id: string; name: string }[];
	edits?: RowEdits;
};

/** 同じ日・同じ時刻は何度も出てくる。時差の計算は 1 回が重いので控える */
function instantCache(timeZone: string) {
	const cache = new Map<string, number>();
	return (serviceDate: string, minute: number): number => {
		const id = `${serviceDate}|${minute}`;
		let found = cache.get(id);
		if (found === undefined) {
			found = toInstant(serviceDate, minute, timeZone).getTime();
			cache.set(id, found);
		}
		return found;
	};
}

export function convertReservations(
	table: ImportTable,
	map: ColumnMap,
	options: ReservationConvertOptions,
): readonly ImportRow<ImportedReservation>[] {
	const isPast = options.kind === "past_reservations";
	const today = toServiceTime(new Date(options.nowMs), options.timeZone, options.dayEndHour).serviceDate;
	const dateOptions = (field: string, purpose: DateOptions["purpose"]): DateOptions => ({
		purpose,
		today,
		timeZone: options.timeZone,
		order: columnDateOrder(table, map, field),
	});
	const visitPurpose = isPast ? "past" : "future";
	const dates = { date: dateOptions("date", visitPurpose), dateTime: dateOptions("date_time", visitPurpose) };
	const receivedAt = dateOptions("received_at", "past");
	const instantOf = instantCache(options.timeZone);
	const courses = new Map((options.courses ?? []).map((course) => [nameKey(course.name), course]));
	const tables = new Map((options.tables ?? []).map((one) => [nameKey(one.name), one]));

	return convertRows<ImportedReservation>(table, map, options.edits, (reader) => {
		const when = readWhen(reader, dates, options, isPast);
		const people = readPeople(reader);
		const person = parsePersonFields(reader, { areaCode: options.areaCode });
		const { status, isUnread: isStatusUnread } = readStatus(reader, isPast);
		const course = readCourses(reader, people.party, courses);
		const table_ = readTables(reader, tables);
		const received = parseDate(reader.get("received_at"), receivedAt);

		const rawBill = reader.get("bill");
		const bill = parsePrice(rawBill);
		if (bill.issue)
			reader.note("check", "bill", bill.issue, rawBill, bill.amount === null ? null : String(bill.amount));

		const staff = reader.get("staff");
		const isNameOnly = person.phoneE164 === null && person.email === null;
		const notes = [
			reader.get("staff_note"),
			staff && `担当: ${staff}`,
			// 読めなかった値は、確かめたあとで探せるようにメモへ残す
			bill.amount === null && bill.issue !== null ? `前の台帳の会計額: ${rawBill}` : "",
			isStatusUnread ? `前の台帳の状態: ${reader.get("status")}` : "",
			when?.unreadStay ? `前の台帳の滞在: ${when.unreadStay}` : "",
			...table_.remarks,
			...person.remarks,
			// 電話もメールも無い予約は顧客を作らないので、読みと会社の置き場がここしか無い
			...(isNameOnly && person.nameKana && person.nameKana !== person.name ? [`読み: ${person.nameKana}`] : []),
			...(isNameOnly && person.company && person.company !== person.name ? [`会社: ${person.company}`] : []),
			...reader.extras(),
		].filter((line) => line !== "");
		const request = reader.get("guest_request");

		if (when === null || people.party === null) return { key: `row:${reader.rowNo}`, record: null };
		const startMs = instantOf(when.serviceDate, when.startMinute);
		const givenId = nfkc(reader.get("external_id")).trim();
		const who = person.phoneE164 ?? person.email ?? nameKey(person.name);
		const key = givenId ? `id:${givenId}` : `at:${shortHash(`${when.serviceDate}|${when.startMinute}|${who}`)}`;
		return {
			key,
			record: {
				externalId: givenId || key,
				serviceDate: when.serviceDate,
				startMinute: when.startMinute,
				durationMinutes: when.durationMinutes,
				startMs,
				partySize: people.party,
				childCount: people.children,
				status,
				guestName: person.name,
				guestNameKana: person.nameKana,
				guestCompany: person.company,
				guestPhoneE164: person.phoneE164,
				guestEmail: person.email,
				allergies: person.allergies,
				guestRequest: request ? reader.cut("guest_request", request, 2000) : null,
				staffNote: notes.length > 0 ? reader.cut("staff_note", notes.join("\n"), 2000) : null,
				occasion: reader.get("occasion") ? reader.cut("occasion", reader.get("occasion"), 100) : null,
				tags: parseList(reader.get("tags"), 20).map((tag) => reader.cut("tags", tag, 50)),
				courses: course,
				tableIds: table_.ids,
				sourceMedia: reader.get("source") ? reader.cut("source", reader.get("source"), 50) : null,
				billAmount: bill.amount,
				receivedAtMs: received.date === null ? null : instantOf(received.date, received.minute ?? 0),
			},
		};
	});
}

type When = Pick<ImportedReservation, "serviceDate" | "startMinute" | "durationMinutes"> & {
	/** 終わりの時刻か滞在の時間が書いてあるのに、読めなかった */
	unreadStay: string | null;
};

function readWhen(
	reader: RowReader,
	dates: { date: DateOptions; dateTime: DateOptions },
	options: ReservationConvertOptions,
	isPast: boolean,
): When | null {
	const combined = reader.get("date_time");
	const dateField = combined ? "date_time" : "date";
	const rawDate = combined || reader.get("date");
	const parsedDate = parseDate(rawDate, combined ? dates.dateTime : dates.date);
	let date = parsedDate.date;
	for (const fix of parsedDate.fixes) reader.note("fixed", dateField, fix, rawDate, date);
	for (const guess of parsedDate.guesses) reader.note("check", dateField, guess, rawDate, date);
	if (date === null) {
		reader.note("blocked", dateField, parsedDate.issue ?? "required_missing", rawDate);
		return null;
	}

	let minute = parsedDate.minute;
	let { endMinute } = parsedDate;
	let timeIssue: NoteCode = "time_missing";
	const rawTime = reader.get("time");
	if (rawTime) {
		const ranges = /\d\s*(?:-|~|〜|～|－|から)\s*\D{0,2}\d/.test(rawTime) ? parseTimeRanges(rawTime) : null;
		if (ranges && ranges.slots.length > 0) {
			minute = ranges.slots[0].startMinute;
			endMinute = ranges.slots[0].endMinute;
		} else {
			const parsed = parseTime(rawTime);
			for (const fix of parsed.fixes) reader.note("fixed", "time", fix, rawTime, minuteText(parsed.minute));
			if (parsed.issue) timeIssue = parsed.issue;
			minute = parsed.minute ?? minute;
		}
	}
	if (minute === null) {
		const fallback = isPast ? (options.defaultStartMinute ?? null) : null;
		const level = fallback === null ? "blocked" : timeIssue === "time_missing" ? "fixed" : "check";
		reader.note(level, "time", timeIssue, rawTime, minuteText(fallback));
		if (fallback === null) return null;
		minute = fallback;
	}

	// 暦の «25 日 1:30» は 24 日の営業。«24 日 25:30» と同じ予約になる
	const boundary = (options.dayEndHour - 24) * 60;
	let shift = 0;
	if (minute < boundary) {
		date = previousDay(date);
		shift = 1440;
		// 日時が 1 つの欄なら暦の日付に決まる。日付と時刻が別の欄だと、日付が営業日のこともある
		const level = rawTime ? "check" : "fixed";
		reader.note(
			level,
			rawTime ? "time" : dateField,
			"time_late_night",
			rawTime || rawDate,
			`${date} ${minuteText(minute + shift)}`,
		);
	}
	const startMinute = minute + shift;

	const rawEnd = reader.get("end_time");
	if (rawEnd) {
		// «2026/12/24 20:00» のように日付つきで入っていることもある
		const asDate = parseDate(rawEnd, { ...dates.date, purpose: "any" });
		// «午後6時» «8時» と、午後を始めにだけ書く
		const span = rawTime ? parseTimeSpan(rawTime, rawEnd).slot : null;
		endMinute = span?.endMinute ?? parseTime(rawEnd).minute ?? asDate.minute;
	}
	let durationMinutes: number | null = null;
	if (endMinute !== null) {
		let length = endMinute - minute;
		if (length <= 0) length += 1440;
		if (length >= 15 && length <= 720) durationMinutes = length;
		else reader.note("check", "end_time", "end_before_start", rawEnd || rawTime);
	}
	const rawDuration = reader.get("duration");
	if (durationMinutes === null && rawDuration) {
		const parsed = parseDuration(rawDuration);
		if (parsed.issue) reader.note("check", "duration", parsed.issue, rawDuration);
		durationMinutes = parsed.minutes;
	}
	const unreadStay = durationMinutes === null ? rawEnd || rawDuration || null : null;
	return { serviceDate: date, startMinute, durationMinutes, unreadStay };
}

const minuteText = (minute: number | null) =>
	minute === null ? null : `${Math.floor(minute / 60)}:${String(minute % 60).padStart(2, "0")}`;
const previousDay = (date: string) => new Date(Date.parse(date) - 86_400_000).toISOString().slice(0, 10);

function readPeople(reader: RowReader): { party: number | null; children: number } {
	const read = (field: string) => {
		const raw = reader.get(field);
		const parsed = parseParty(raw);
		// «子ども 0» は正しい書き方
		const isZero = /^0+(?:\.0+)?(?:名|人)?$/.test(nfkc(raw).trim());
		if (parsed.issue && !isZero)
			reader.note("check", field, parsed.issue, raw, parsed.party === null ? null : String(parsed.party));
		return parsed;
	};
	const whole = read("party");
	const adults = read("adults").party;
	const children = read("children").party ?? whole.children ?? 0;
	let party = whole.party ?? (adults === null && children === 0 ? null : (adults ?? 0) + children);
	// «人数» が大人だけを数えていて、子どもが別の列にある
	if (whole.party !== null && children > 0 && whole.party === adults) party = whole.party + children;
	if (party !== null && children > party) party = children;
	if (party === null) {
		const raw = reader.get("party") || reader.get("adults");
		reader.note("blocked", "party", raw ? "count_invalid" : "count_missing", raw);
	}
	return { party, children };
}

function readStatus(reader: RowReader, isPast: boolean): { status: ImportedReservation["status"]; isUnread: boolean } {
	const raw = reader.get("status");
	const { status, isUnknown, isBeforeVisit } = parseStatus(raw);
	const read = (as: ImportedReservation["status"], isUnread = false) => ({ status: as, isUnread });
	if (isUnknown) {
		const assumed = isPast ? "left" : "confirmed";
		reader.note("check", "status", "status_unknown", raw, assumed);
		return read(assumed, true);
	}
	if (status === "cancelled" || status === "no_show") return read(status);
	if (!isPast) {
		if (status === "requested") reader.note("check", "status", "status_tentative", raw, "confirmed");
		return read("confirmed");
	}
	// 過ぎた予約が «来店前» «返事待ち» のまま残っている。来たのかどうか分からない
	if (isBeforeVisit || status === "requested") {
		reader.note("check", "status", "status_assumed", raw, "no_show");
		return read("no_show");
	}
	return read("left");
}

function readCourses(
	reader: RowReader,
	party: number | null,
	known: ReadonlyMap<string, { id: string; name: string }>,
): readonly ImportedCourse[] {
	const raw = reader.get("course");
	if (
		raw === "" ||
		/^(?:なし|無し|無|席のみ|席だけ|席のみ予約|席のみのご予約|お席のみ|未定|-|アラカルト)$/.test(nfkc(raw).trim())
	)
		return [];
	const rawPrice = reader.get("course_price");
	const price = parsePrice(rawPrice);
	const count = parseCount(reader.get("course_count")).value;
	// «見本コース×4、飲み放題×4»。名前の中の «/» は割らない
	const text = raw.includes("「")
		? raw
		: raw.replace(/([×x*]\s?\d{1,3}\s*(?:名様?|人前?|個|つ)?)\s*[,，/／]/gi, "$1\n");
	return splitItems(text, /[、\n]/)
		.map(({ text: part }) => part)
		.map((part, index) => {
			const matched = /^(.*?)\s*[×xｘ*＊]\s*([\d０-９]{1,3})\s*(?:名様?|人前?|個|つ)?$/i.exec(part);
			const name = reader.cut("course", matched ? matched[1] : part, 100);
			// «見本コース 5,000円»
			const priced = /^(.+?)[\s(]*[¥\\]?\s*(\d{1,3}(?:,\d{3})+|\d{3,6})円\)?$/.exec(nfkc(name));
			const course = known.get(nameKey(name)) ?? (priced ? known.get(nameKey(priced[1])) : undefined);
			if (!course && known.size > 0) reader.note("check", "course", "course_unknown", part, name);
			const written = priced ? Number(priced[2].replace(/,/g, "")) : null;
			return {
				courseId: course?.id ?? null,
				name: course?.name ?? name,
				quantity: Math.max(1, matched ? Number(nfkc(matched[2])) : (count ?? party ?? 1)),
				unitAmount: (index === 0 ? price.amount : null) ?? written,
			};
		});
}

function readTables(
	reader: RowReader,
	known: ReadonlyMap<string, { id: string; name: string }>,
): { ids: readonly string[]; remarks: readonly string[] } {
	const raw = reader.get("table");
	if (raw === "") return { ids: [], remarks: [] };
	const whole = known.get(nameKey(raw));
	const names = whole
		? [raw]
		: splitItems(raw, /[、,，+＋/／&＆\n]/).flatMap(({ text, isLiteral }) =>
				isLiteral ? [text] : text.split(/\s+と\s+/).filter(Boolean),
			);
	const ids: string[] = [];
	const unknown: string[] = [];
	for (const name of names) {
		const found =
			known.get(nameKey(name)) ?? known.get(nameKey(name.replace(/(?:番|卓|番卓|番テーブル|テーブル)$/, "")));
		if (!found) unknown.push(name);
		else if (!ids.includes(found.id)) ids.push(found.id);
	}
	if (unknown.length === 0) return { ids, remarks: [] };
	if (known.size > 0) reader.note("check", "table", "table_unknown", raw, unknown.join("、"));
	// 一部しか分からない卓割りは使わない。半分の卓に全員を座らせてしまう
	return { ids: [], remarks: [`前の台帳の卓: ${raw}`] };
}
