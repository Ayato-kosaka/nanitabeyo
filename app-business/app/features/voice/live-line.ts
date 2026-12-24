import { LINE_RATE, type LineMessage, type VoiceLiveTicket } from "@shared/contracts/voice";
import workletUrl from "./mic-worklet.js?url";

/**
 * #2194 音声モデルとの通話の線。マイクの声を送り、届いた声を流す。
 *
 * 【設計】形は電話の会社の線と同じ（shared/contracts/voice の LINE_PATH）。電話でも画面でも、
 * サーバーは «どこまで聞かせたか» を、この線が返す合図だけで決める。だから、流し終えてから返す。
 */
export type LineEvents = {
	/** 会話が 1 つ進んだ */
	onAdvance: () => void;
	/** AI の声が流れ始めた・止まった */
	onSpeaking: (isSpeaking: boolean) => void;
	/** 音声モデルにつながらない */
	onUnavailable: () => void;
	onClose: () => void;
};
export type Line = { close: () => void };
export type MicrophoneFailure = "blocked" | "no_microphone";
/** 許しをもらったマイク。通話を始める前に取り、始められなければ close で放す */
export type Microphone = { connect: (ticket: VoiceLiveTicket, events: LineEvents) => Line; close: () => void };

export const canCall = () =>
	typeof AudioWorkletNode === "function" && navigator.mediaDevices?.getUserMedia !== undefined;

/** ボタンを押した直後に呼ぶ（あとで作ると、音を出すことをブラウザが許さない） */
export async function openMicrophone(): Promise<Microphone | MicrophoneFailure> {
	const audio = new AudioContext({ sampleRate: LINE_RATE });
	try {
		const stream = await navigator.mediaDevices.getUserMedia({
			// AI の声をマイクが拾うと、さえぎられたと数えてしまう
			audio: { channelCount: 1, echoCancellation: true, noiseSuppression: true, autoGainControl: true },
		});
		const close = () => {
			stream.getTracks().forEach((track) => track.stop());
			if (audio.state !== "closed") void audio.close();
		};
		await Promise.all([audio.resume(), audio.audioWorklet.addModule(workletUrl)]);
		return { close, connect: (ticket, events) => connect(audio, stream, ticket, events, close) };
	} catch (error) {
		void audio.close();
		return error instanceof DOMException && error.name === "NotFoundError" ? "no_microphone" : "blocked";
	}
}

function connect(
	audio: AudioContext,
	stream: MediaStream,
	{ url, ticket }: VoiceLiveTicket,
	events: LineEvents,
	closeMicrophone: () => void,
): Line {
	const socket = new WebSocket(url);
	socket.binaryType = "arraybuffer";
	const send = (data: string | ArrayBuffer) => {
		if (socket.readyState === WebSocket.OPEN) socket.send(data);
	};
	const player = new Player(audio, events.onSpeaking, (payload) =>
		send(JSON.stringify({ event: "websocket:notify", payload })),
	);
	const source = audio.createMediaStreamSource(stream);
	const microphone = new AudioWorkletNode(audio, "microphone", { numberOfOutputs: 0 });
	microphone.port.onmessage = ({ data }: MessageEvent<ArrayBuffer>) => send(data);
	socket.onopen = () => {
		send(JSON.stringify({ event: "websocket:connected", ticket }));
		source.connect(microphone);
	};
	socket.onmessage = ({ data }: MessageEvent<string | ArrayBuffer>) => {
		if (typeof data !== "string") return player.play(data);
		const message = JSON.parse(data) as LineMessage;
		if ("action" in message) {
			if (message.action === "clear") player.clear();
			else player.mark(message.payload);
		} else if (message.event === "call:advanced") events.onAdvance();
		else events.onUnavailable();
	};
	socket.onclose = () => {
		source.disconnect();
		player.clear();
		closeMicrophone();
		events.onClose();
	};
	return { close: () => socket.close(1000) };
}

/** 届いた声を順に隙間なく流す。声は実際の何倍もの速さで届く */
export class Player {
	private readonly playing = new Set<AudioBufferSourceNode>();
	/** さえぎられて捨てた声 */
	private readonly dropped = new WeakSet<AudioBufferSourceNode>();
	private endsAt = 0;
	private last: AudioBufferSourceNode | null = null;

	constructor(
		private readonly audio: Pick<AudioContext, "currentTime" | "createBuffer" | "createBufferSource" | "destination">,
		private readonly onSpeaking: (isSpeaking: boolean) => void,
		private readonly onPlayed: (payload: unknown) => void,
	) {}

	play(pcm: ArrayBuffer): void {
		const samples = Float32Array.from(new Int16Array(pcm), (value) => value / 32768);
		if (samples.length === 0) return;
		const buffer = this.audio.createBuffer(1, samples.length, LINE_RATE);
		buffer.copyToChannel(samples, 0);
		const source = this.audio.createBufferSource();
		source.buffer = buffer;
		source.connect(this.audio.destination);
		// 途切れた後の最初の声は、続きが間に合うように少しだけ遅らせる
		const startsAt = this.endsAt > this.audio.currentTime ? this.endsAt : this.audio.currentTime + 0.06;
		this.endsAt = startsAt + buffer.duration;
		if (this.playing.size === 0) this.onSpeaking(true);
		this.playing.add(source);
		this.last = source;
		source.addEventListener("ended", () => {
			if (this.playing.delete(source) && this.playing.size === 0) this.onSpeaking(false);
		});
		source.start(startsAt);
	}

	/** ここまで流したら知らせる。捨てた声の合図は返さない */
	mark(payload: unknown): void {
		const { last } = this;
		if (!last || !this.playing.has(last)) return this.onPlayed(payload);
		last.addEventListener("ended", () => {
			if (!this.dropped.has(last)) this.onPlayed(payload);
		});
	}

	clear(): void {
		if (this.playing.size === 0) return;
		for (const source of this.playing) {
			this.dropped.add(source);
			source.stop();
		}
		this.playing.clear();
		this.endsAt = 0;
		this.onSpeaking(false);
	}
}
