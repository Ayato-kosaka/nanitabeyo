import type { SpeakingRate } from "@shared/contracts/voice";

/**
 * #2194 ブラウザの音声認識と読み上げ。外部サービスの契約が要らない試用だけで使う。
 *
 * 【設計】聞くのと話すのは同時にしない。端末のスピーカーから出た AI の声を、マイクが客の声として拾うため。
 * 話の途中で割り込むときは、画面のボタンで読み上げを止める。
 */
export type Heard =
	| { kind: "heard"; text: string; alternatives: string[] }
	/** 何も話さなかった */
	| { kind: "silence" }
	| { kind: "stopped" }
	/** マイクが使えない・認識のサービスに届かない。文字の入力へ切り替えてもらう */
	| { kind: "failed"; reason: "blocked" | "no_microphone" | "unavailable" };

type RecognitionResult = { isFinal: boolean; length: number; [index: number]: { transcript: string } };
type Recognition = {
	lang: string;
	interimResults: boolean;
	maxAlternatives: number;
	onresult: ((event: { results: { length: number; [index: number]: RecognitionResult } }) => void) | null;
	onerror: ((event: { error: string }) => void) | null;
	onend: (() => void) | null;
	start: () => void;
	abort: () => void;
};
type RecognitionClass = new () => Recognition;

const recognitionClass = (): RecognitionClass | undefined => {
	const scope = globalThis as { SpeechRecognition?: RecognitionClass; webkitSpeechRecognition?: RecognitionClass };
	return scope.SpeechRecognition ?? scope.webkitSpeechRecognition;
};
export const canListen = () => recognitionClass() !== undefined;
export const canSpeak = () => "speechSynthesis" in globalThis;

const FAILURES: Readonly<Record<string, Extract<Heard, { kind: "failed" }>["reason"]>> = {
	"not-allowed": "blocked",
	"audio-capture": "no_microphone",
	"service-not-allowed": "unavailable",
	network: "unavailable",
	"language-not-supported": "unavailable",
};

export type Listening = { heard: Promise<Heard>; stop: () => void };

/** 1 回の発話を聞く */
export function listen(onInterim: (text: string) => void): Listening {
	const Recognizer = recognitionClass();
	if (!Recognizer) return { heard: Promise.resolve({ kind: "failed", reason: "unavailable" }), stop: () => undefined };
	const recognizer = new Recognizer();
	recognizer.lang = "ja-JP";
	recognizer.interimResults = true;
	recognizer.maxAlternatives = 5;
	let outcome: Heard = { kind: "silence" };
	let interim = "";
	const heard = new Promise<Heard>((resolve) => {
		recognizer.onresult = ({ results }) => {
			const latest = results[results.length - 1];
			if (!latest) return;
			const [text = "", ...alternatives] = Array.from(
				{ length: latest.length },
				(_, index) => latest[index]?.transcript.trim() ?? "",
			);
			interim = text;
			onInterim(text);
			if (latest.isFinal && text) {
				outcome = { kind: "heard", text, alternatives: alternatives.filter(Boolean).slice(0, 4) };
			}
		};
		recognizer.onerror = ({ error }) => {
			const reason = FAILURES[error];
			if (reason) outcome = { kind: "failed", reason };
		};
		recognizer.onend = () => {
			// 確定の前に打ち切られても、画面に出ていた言葉は捨てない
			if (outcome.kind === "silence" && interim) outcome = { kind: "heard", text: interim, alternatives: [] };
			resolve(outcome);
		};
		try {
			recognizer.start();
		} catch {
			resolve({ kind: "failed", reason: "unavailable" });
		}
	});
	return {
		heard,
		stop: () => {
			outcome = { kind: "stopped" };
			recognizer.abort();
		},
	};
}

const RATES: Readonly<Record<SpeakingRate, number>> = { slow: 0.9, normal: 1.1, fast: 1.3 };
export type VoiceChoice = { voiceName: string | null; speakingRate: SpeakingRate };

export const japaneseVoices = (): SpeechSynthesisVoice[] =>
	canSpeak() ? speechSynthesis.getVoices().filter(({ lang }) => /^ja/i.test(lang.replace("_", "-"))) : [];

/** 声の一覧は、最初の問い合わせの後に遅れて届く */
export function watchVoices(onChange: () => void): () => void {
	if (!canSpeak()) return () => undefined;
	speechSynthesis.addEventListener("voiceschanged", onChange);
	return () => speechSynthesis.removeEventListener("voiceschanged", onChange);
}

export type Speaking = { done: Promise<"finished" | "stopped">; stop: () => void };

/** 声の出ない端末でも会話が止まらないように、1 文ごとに待つ長さの上限を持つ */
const longestMs = (sentence: string) => 4_000 + sentence.length * 400;

export function speak(lines: readonly string[], { voiceName, speakingRate }: VoiceChoice): Speaking {
	if (!canSpeak()) return { done: Promise.resolve("finished"), stop: () => undefined };
	const voices = japaneseVoices();
	const voice = voices.find(({ name }) => name === voiceName) ?? voices[0];
	let isStopped = false;
	let finishSentence = () => {};
	// 長い文を 1 度に渡すと、15 秒ほどで黙るブラウザがある
	const sentences = lines.flatMap((line) => line.split(/(?<=[。？?])/)).filter((sentence) => sentence.trim());
	const say = (sentence: string) =>
		new Promise<void>((resolve) => {
			const utterance = new SpeechSynthesisUtterance(sentence);
			utterance.lang = "ja-JP";
			utterance.rate = RATES[speakingRate];
			if (voice) utterance.voice = voice;
			const timer = setTimeout(resolve, longestMs(sentence));
			finishSentence = () => {
				clearTimeout(timer);
				resolve();
			};
			utterance.onend = finishSentence;
			utterance.onerror = finishSentence;
			speechSynthesis.speak(utterance);
		});
	const run = async () => {
		speechSynthesis.cancel();
		for (const sentence of sentences) {
			if (isStopped) break;
			await say(sentence);
		}
		return isStopped ? ("stopped" as const) : ("finished" as const);
	};
	return {
		done: run(),
		stop: () => {
			isStopped = true;
			speechSynthesis.cancel();
			finishSentence();
		},
	};
}
