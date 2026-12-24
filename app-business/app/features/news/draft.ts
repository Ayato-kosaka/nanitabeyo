import { NEWS_DEFAULT_DAYS, NEWS_MAX_DAYS, type NewsTranslations, type StoreNews } from "@shared/contracts/storeNews";
import { MENU_LANGUAGES, type Translations } from "@shared/domain/menu";
import { addDays, toInstant, toServiceTime } from "@shared/domain/serviceDate";

/** 店の暦の日と、0:00 からの分。終わりの 24:00 は «その日の終わり» */
export type Moment = { date: string; minute: number };
export type NewsDraft = {
	title: string;
	body: string;
	image: StoreNews["image"];
	translations: NewsTranslations;
	showsOnBooking: boolean;
	isPublished: boolean;
	starts: Moment;
	ends: Moment;
};

export function toMoment(ms: number, timeZone: string, isEnd = false): Moment {
	const { serviceDate: date, minute } = toServiceTime(new Date(ms), timeZone, 24);
	// 1/3 の 24:00 に終わるものを «1/4 0:00» と見せると、1/4 まで出ると読まれる
	return isEnd && minute === 0 ? { date: addDays(date, -1), minute: 1440 } : { date, minute };
}
export const toMs = ({ date, minute }: Moment, timeZone: string): number => toInstant(date, minute, timeZone).getTime();

export function newDraft(nowMs: number, timeZone: string): NewsDraft {
	const { date, minute } = toMoment(nowMs, timeZone);
	return {
		title: "",
		body: "",
		image: null,
		translations: {},
		showsOnBooking: false,
		isPublished: true,
		starts: { date, minute: Math.floor(minute / 30) * 30 },
		ends: { date: addDays(date, NEWS_DEFAULT_DAYS), minute: 1440 },
	};
}
export const toDraft = (news: StoreNews, timeZone: string): NewsDraft => ({
	title: news.title,
	body: news.body ?? "",
	image: news.image,
	translations: news.translations,
	showsOnBooking: news.showsOnBooking,
	isPublished: news.isPublished,
	starts: toMoment(news.startsMs, timeZone),
	ends: toMoment(news.endsMs, timeZone, true),
});

export type PeriodError = "order" | "length" | null;
export function periodError(draft: NewsDraft, timeZone: string): PeriodError {
	const [from, until] = [toMs(draft.starts, timeZone), toMs(draft.ends, timeZone)];
	if (from >= until) return "order";
	return until - from > NEWS_MAX_DAYS * 86_400_000 ? "length" : null;
}

export const toBody = (draft: NewsDraft, timeZone: string) => ({
	title: draft.title.trim(),
	body: draft.body.trim() || null,
	imagePath: draft.image?.path ?? null,
	translations: draft.translations,
	showsOnBooking: draft.showsOnBooking,
	isPublished: draft.isPublished,
	startsMs: toMs(draft.starts, timeZone),
	endsMs: toMs(draft.ends, timeZone),
});

/** 翻訳の入力欄は «名前と説明» で作ってあるので、出入りで呼び替える */
export function toFieldTranslations(news: NewsTranslations): Translations {
	const field: Translations = {};
	for (const language of MENU_LANGUAGES) {
		const { title, body, isDraft } = news[language] ?? {};
		if (title || body)
			field[language] = {
				...(title && { name: title }),
				...(body && { description: body }),
				...(isDraft && { isDraft }),
			};
	}
	return field;
}
export function fromFieldTranslations(field: Translations): NewsTranslations {
	const news: NewsTranslations = {};
	for (const language of MENU_LANGUAGES) {
		const { name, description, isDraft } = field[language] ?? {};
		if (name || description)
			news[language] = {
				...(name && { title: name }),
				...(description && { body: description }),
				...(isDraft && { isDraft }),
			};
	}
	return news;
}
