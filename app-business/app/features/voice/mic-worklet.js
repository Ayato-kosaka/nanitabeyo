/** マイクの音を 20 ミリ秒ずつの 16bit にして返す。画面の処理が重くても途切れないよう、音声用のスレッドで動かす */
class Microphone extends AudioWorkletProcessor {
	constructor() {
		super();
		this.frame = new Int16Array(sampleRate / 50);
		this.length = 0;
	}
	process([[channel] = []]) {
		for (const value of channel ?? []) {
			this.frame[this.length++] = Math.max(-1, Math.min(1, value)) * 32767;
			if (this.length < this.frame.length) continue;
			this.port.postMessage(this.frame.buffer, [this.frame.buffer]);
			this.frame = new Int16Array(sampleRate / 50);
			this.length = 0;
		}
		return true;
	}
}
registerProcessor("microphone", Microphone);
