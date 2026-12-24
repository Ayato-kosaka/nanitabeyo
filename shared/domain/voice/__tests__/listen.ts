/**
 * 客の耳。AI が読み上げた文だけから、日付・時刻・人数・席・コース・名前・番号・アレルギーを聞き取る。
 *
 * 作り手の状態（下書きや readbacks）を見て «合っている» と判断すると、復唱が中身を言い落としても
 * 客役は気づかない。電話の客には文しか届かないので、判断の材料も文だけにする。
 * 聞き取りの本体（hear*.ts）とも共有しない。
 */
export type Heard = {
	date: string | null;
	minute: number | null;
	adults: number | null;
	children: number;
	seat: string | null;
	course: string | null;
};
export type HeardReadback = Heard & {
	/** 変更のときの、元の予約 */
	before: Heard | null;
	name: string | null;
	phone: string | null;
	allergies: string[];
	request: string | null;
};

const SEATS: Readonly<Record<string, string>> = { 個室: "room", テーブル席: "table", カウンター席: "counter" };
const COURSES: Readonly<Record<string, string>> = { おまかせ8品のコース: "chef8", 季節の5品のコース: "season5" };

const only = (text: string, table: Readonly<Record<string, string>>): string | null => {
	const found = Object.keys(table).filter((words) => text.includes(words));
	if (found.length > 1) throw new Error(`2 つ読んだ: ${found.join("と")}`);
	return found.length === 0 ? null : table[found[0]];
};

/** «1月9日、土曜日、夜の7時半、大人3名様、お子さま1名様、個室» */
export function listen(text: string): Heard {
	const date = /(\d+)月(\d+)日、(.)曜日/.exec(text);
	const time = /(朝|お昼|夕方|夜|深夜)の(\d+)時(半)?/.exec(text);
	const mixed = /大人(\d+)名様、お子さま(\d+)名様/.exec(text);
	const whole = /(\d+)名様/.exec(text);
	const hour = time && Number(time[2]) + (time[1] === "朝" || Number(time[2]) >= 11 ? 0 : 12);
	const iso = date && `2027-${date[1].padStart(2, "0")}-${date[2].padStart(2, "0")}`;
	if (iso && "日月火水木金土"[new Date(`${iso}T00:00:00Z`).getUTCDay()] !== date[3])
		throw new Error(`日付と曜日が合わない: ${text}`);
	return {
		date: iso,
		minute: hour === null ? null : hour * 60 + (time![3] ? 30 : 0),
		adults: mixed ? Number(mixed[1]) : whole ? Number(whole[1]) : null,
		children: mixed ? Number(mixed[2]) : 0,
		seat: only(text, SEATS),
		course: only(text, COURSES),
	};
}

export function listenReadback(text: string): HeardReadback {
	// «夜の8時ですね。復唱いたします。…»。前置きの言い直しは復唱に数えない
	text = text.slice(Math.max(0, text.lastIndexOf("復唱いたします。")));
	// 要望の文にも «カウンター席は避けたい» のように席の名前が入る
	const request = /ご希望は「(.+?)」と店に伝えます/.exec(text);
	const allergies = /アレルギーは「(.+?)」と控えました/.exec(text);
	const body = text.replace(/ご希望は「.+?」/, "").replace(/アレルギー(?:は|の)「.+?」/g, "");
	const [head, tail] = body.includes("のご予約を、") ? body.split("のご予約を、") : [null, body];
	const phone = /お電話番号は([\d-]+)/.exec(body) ?? /下4桁、(\d{4})/.exec(body);
	return {
		...listen(tail),
		before: head === null ? null : listen(head),
		name: /お名前は(.+?)様/.exec(body)?.[1] ?? null,
		phone: phone?.[1].replace(/-/g, "") ?? null,
		allergies: allergies ? allergies[1].split("、") : [],
		request: request?.[1] ?? null,
	};
}
