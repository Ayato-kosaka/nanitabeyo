import { MAX_RECORDING_SECONDS, RECORDING_TYPES } from "@shared/contracts/bookingMemo";

/**
 * #2282 マイクの録音 1 回分。録音は端末のメモリにだけ置き、呼んだ側へ渡したら手放す。
 */
export type RecordingEvents = {
	onTick: (state: { seconds: number; isQuiet: boolean }) => void;
	/** isCut は、マイクの切断や着信で途中で終わったこと。そこまでの録音は渡す */
	onStop: (recording: Blob, isCut: boolean) => void;
};
export type Recording = { stop: () => void; cancel: () => void };
export type RecordingFailure = "denied" | "noMicrophone" | "unsupported";

/** この大きさ（0〜1 の実効値）を下回る間は、声が入っていないとみなす */
const QUIET_BELOW = 0.01;
/** 話し始めるまでの間や、息継ぎでは知らせない */
const QUIET_SECONDS = 4;

export async function startRecording(events: RecordingEvents): Promise<Recording | RecordingFailure> {
	if (typeof MediaRecorder !== "function" || !navigator.mediaDevices?.getUserMedia) return "unsupported";
	let stream: MediaStream;
	try {
		stream = await navigator.mediaDevices.getUserMedia({
			audio: { channelCount: 1, echoCancellation: true, noiseSuppression: true, autoGainControl: true },
		});
	} catch (error) {
		return error instanceof DOMException && error.name === "NotFoundError" ? "noMicrophone" : "denied";
	}
	const release = () => stream.getTracks().forEach((track) => track.stop());
	const mimeType = RECORDING_TYPES.find((type) => MediaRecorder.isTypeSupported(type));
	if (!mimeType) {
		release();
		return "unsupported";
	}

	let recorder: MediaRecorder;
	try {
		recorder = new MediaRecorder(stream, { mimeType, audioBitsPerSecond: 48_000 });
		// 1 秒ごとに区切る。途中で切断されても、そこまでの音声が残る
		recorder.start(1000);
	} catch {
		release();
		return "unsupported";
	}
	const loudness = measure(stream);
	let chunks: Blob[] = [];
	let isAsked = false;
	let isCanceled = false;
	let seconds = 0;
	let quietSeconds = 0;
	const stop = () => {
		isAsked = true;
		if (recorder.state !== "inactive") recorder.stop();
	};
	const timer = setInterval(() => {
		seconds += 1;
		quietSeconds = loudness.takePeak() < QUIET_BELOW ? quietSeconds + 1 : 0;
		events.onTick({ seconds, isQuiet: quietSeconds >= QUIET_SECONDS });
		if (seconds >= MAX_RECORDING_SECONDS) stop();
	}, 1000);
	recorder.ondataavailable = ({ data }) => {
		if (data.size > 0) chunks.push(data);
	};
	recorder.onstop = () => {
		clearInterval(timer);
		loudness.close();
		release();
		const recording = new Blob(chunks, { type: mimeType });
		chunks = [];
		if (!isCanceled) events.onStop(recording, !isAsked);
	};
	// マイクが外れても録音が自動で終わらないブラウザがある
	stream.getTracks().forEach((track) => {
		track.onended = () => {
			if (recorder.state !== "inactive") recorder.stop();
		};
	});
	return {
		stop,
		cancel: () => {
			isCanceled = true;
			stop();
		},
	};
}

/** 前に聞いてからの、声の大きさの最大値 */
function measure(stream: MediaStream) {
	if (typeof AudioContext !== "function") return { takePeak: () => 1, close: () => {} };
	const audio = new AudioContext();
	const analyser = audio.createAnalyser();
	audio.createMediaStreamSource(stream).connect(analyser);
	const samples = new Float32Array(analyser.fftSize);
	let peak = 0;
	const timer = setInterval(() => {
		analyser.getFloatTimeDomainData(samples);
		peak = Math.max(peak, Math.sqrt(samples.reduce((sum, value) => sum + value * value, 0) / samples.length));
	}, 100);
	return {
		takePeak: () => {
			// 止められたままの AudioContext は 0 しか返さない。声が無いことにはしない
			const taken = audio.state === "running" ? peak : 1;
			peak = 0;
			return taken;
		},
		close: () => {
			clearInterval(timer);
			void audio.close();
		},
	};
}
