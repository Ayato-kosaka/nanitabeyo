import { MAX_FACTS, type VoiceSettings, type VoiceSettingsInput } from "@shared/contracts/voice";
import { formatPhone, toE164 } from "../../lib/phone";

type FactDraft = { key: string; keywords: string; answer: string };
type HoursDraft = VoiceSettingsInput["transferHours"][number] & { key: string };
/** 画面で打っている途中の形。番号と言葉は、打ったままの文字で持つ */
export type SettingsDraft = Omit<VoiceSettingsInput, "transferPhoneE164" | "transferHours" | "facts"> & {
	transferPhone: string;
	transferHours: HoursDraft[];
	facts: FactDraft[];
};
export type SettingsErrors = {
	transferPhone: boolean;
	hours: ReadonlySet<string>;
	facts: ReadonlySet<string>;
	count: number;
};

const MAX_KEYWORDS = 8;
const MAX_KEYWORD_LENGTH = 20;

export const toDraft = ({
	lockNo,
	isAnswering,
	confirmMode,
	greetingName,
	greetingExtra,
	maxParty,
	ask,
	allowChange,
	allowCancel,
	transferPhoneE164,
	transferHours,
	facts,
	transcriptDays,
	voiceName,
	speakingRate,
}: VoiceSettings): SettingsDraft => ({
	lockNo,
	isAnswering,
	confirmMode,
	greetingName,
	greetingExtra,
	maxParty,
	ask,
	allowChange,
	allowCancel,
	transcriptDays,
	voiceName,
	speakingRate,
	transferPhone: transferPhoneE164 ? formatPhone(transferPhoneE164) : "",
	// 並びの番号をキーにする。読み直した同じ中身を «変更あり» と数えない
	transferHours: transferHours.map((hours, index) => ({ ...hours, key: `saved-${index}` })),
	facts: facts.map(({ keywords, answer }, index) => ({ key: `saved-${index}`, keywords: keywords.join("、"), answer })),
});

export const splitKeywords = (text: string) => [
	...new Set(
		text
			.split(/[、,，\n]/)
			.map((word) => word.trim())
			.filter(Boolean),
	),
];

const isFactValid = ({ keywords, answer }: FactDraft) => {
	const words = splitKeywords(keywords);
	return (
		words.length > 0 &&
		words.length <= MAX_KEYWORDS &&
		words.every((word) => word.length <= MAX_KEYWORD_LENGTH) &&
		answer.trim() !== ""
	);
};

export function errorsOf(draft: SettingsDraft): SettingsErrors {
	const hours = new Set(
		draft.transferHours
			.filter(({ daysOfWeek, startMinute, endMinute }) => daysOfWeek.length === 0 || startMinute >= endMinute)
			.map(({ key }) => key),
	);
	const facts = new Set(draft.facts.filter((fact) => !isFactValid(fact)).map(({ key }) => key));
	const transferPhone = draft.transferPhone.trim() !== "" && toE164(draft.transferPhone) === null;
	return { transferPhone, hours, facts, count: Number(transferPhone) + hours.size + facts.size };
}

export const toInput = ({ transferPhone, transferHours, facts, ...rest }: SettingsDraft): VoiceSettingsInput => ({
	...rest,
	greetingName: rest.greetingName?.trim() || null,
	greetingExtra: rest.greetingExtra?.trim() || null,
	transferPhoneE164: toE164(transferPhone),
	transferHours: transferHours.map(({ daysOfWeek, startMinute, endMinute }) => ({
		daysOfWeek,
		startMinute,
		endMinute,
	})),
	facts: facts.map(({ keywords, answer }) => ({ keywords: splitKeywords(keywords), answer: answer.trim() })),
});

export const canAddFact = ({ facts }: SettingsDraft) => facts.length < MAX_FACTS;
