import {
  correctionOf,
  noteAiTurn,
  noteCallerTurn,
  runVoiceTool,
  summarize,
  type VoiceEnv,
  type VoiceSession,
  voiceToolDefinitions,
  type VoiceToolResult,
} from '@shared/domain/voice';
import { liveInstructions } from '@shared/domain/voice/instructions';
import { JA } from '@shared/domain/voice/say.ja';
import type { SpeakingRate } from '@shared/contracts/voice';
import type { CallLine } from './call-line';
import { addUsage } from './cost';
import type { LiveProvider } from './live-config';
import { ModelConnection } from './model-connection';
import {
  at,
  audioMsOf,
  type LiveEvent,
  type LiveToolCall,
  type LiveToolReply,
  type LiveUsage,
} from './protocol';

export type LiveStep = <T>(
  work: (
    session: VoiceSession,
    env: VoiceEnv,
  ) => Promise<{ session: VoiceSession; result: T }>,
  endedReason?: string,
) => Promise<{ session: VoiceSession; result: T } | null>;

export type LiveReport = {
  provider: string | null;
  model: string | null;
  usage: LiveUsage;
  /** 客が話し終えてから、AI の声が返るまで */
  replies: { count: number; totalMs: number; maxMs: number };
  /** つなぎ直した回数 */
  reconnects: number;
};

export type LiveCallSetup = {
  line: CallLine;
  providers: readonly LiveProvider[];
  speakingRate: SpeakingRate;
  /** 会話を 1 つ進めて保存する。もう終わっている通話なら null */
  step: LiveStep;
  /** 会話が進んだ（画面の文字を読み直してもらう） */
  onAdvance: () => void;
  /** AI がつながらない・途中で使えなくなった。電話なら、店の人か案内の音声へ移す */
  onNoModel: () => Promise<void>;
  onEnd: (report: LiveReport) => Promise<void>;
  /** つながらない・切れた理由。中身（話した言葉）は渡さない */
  onProblem: (problem: {
    provider: string;
    code: string;
    stage: string;
  }) => void;
  limitMs: number;
  timing?: Partial<LiveTiming>;
};
export type LiveTiming = {
  /** これだけ黙っていたら声をかける */
  silenceMs: number;
  /** 確定の前に、客の言葉の文字起こしが届くのを待つ長さ */
  transcriptMs: number;
  /** 最後の案内が始まらなくても、これだけ待ったら切る */
  goodbyeMs: number;
  /** 客が話したのに、これだけ返事が無ければ、つなぎ先を替える */
  replyMs: number;
  /** 上限のこれだけ前に、終わりの案内を始める */
  wrapUpMs: number;
};
const TIMING: LiveTiming = {
  silenceMs: 7_000,
  transcriptMs: 1_500,
  goodbyeMs: 6_000,
  replyMs: 12_000,
  wrapUpMs: 40_000,
};
const MAX_SILENCES = 3;
const MAX_CONNECTS = 4;
/**
 * 残りがこれだけなら «最後まで聞いた» とみなす。復唱の終わりの «よろしいですか» に、客は少し早く
 * «はい» を重ねる。ここに予約の中身は入っていない
 */
const TAIL_MS = 700;
/** 客の返事を見て決める道具。文字起こしが遅れて届くモデルでは、そろうのを待ってから動かす */
const NEEDS_ANSWER = new Set([
  'prepare_readback',
  'confirm_booking',
  'change_booking',
  'cancel_booking',
]);

/** AI のひと続きの話 */
type Reply = {
  no: number;
  mark: string;
  text: string;
  itemId: string | null;
  startsAtMs: number;
  lengthMs: number;
  /** 全部届いた。あとは流し終えるのを待つだけ */
  isDone: boolean;
};
type Note =
  | { speaker: 'ai'; text: string; isInterrupted: boolean }
  | { speaker: 'caller'; text: string };

const wait = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

/**
 * #2194 音声の通話 1 本。客との線と、音声モデルとの線の間に立つ。
 *
 * 【設計】
 * - 予約の規則はここに無い。モデルが呼んだ道具は shared/domain/voice の runVoiceTool に渡し、返事だけを返す。
 * - 客と AI の言葉は、**起きた順に** 記録してから道具を動かす。順が違うと、復唱の前の «はい» が
 *   復唱への返事に見える。だから記録も道具も 1 本の列（queue）で動かす。
 * - AI の話を «聞かせた» と記録するのは、線から «流し終えた» と返ってきたときだけ。モデルは実際の
 *   何倍もの速さで音声を送ってくるので、送った時点では客はまだ聞いていない。
 */
export class LiveCall {
  private readonly timing: LiveTiming;
  private model: ModelConnection | null = null;
  private phase: 'talking' | 'closing' | 'ended' = 'talking';
  private queue: Promise<unknown> = Promise.resolve();
  private notes: Note[] = [];

  /** まだ聞かせ終えていない AI の話。古い順 */
  private replies: Reply[] = [];
  private playUntilMs = 0;
  private marks = 0;
  /** 次に届く声・文字は、新しい話の始まり */
  private isNextNew = true;
  /** さえぎられた話の続きが、まだ届いている。相手が «終えた» と言うまで捨てる */
  private isDropping = false;

  /** 客がいま話している言葉（まだ記録していない分） */
  private heard = '';
  private heardFromMs = 0;
  private heardAtMs = 0;
  private hasAnswered = false;
  /** 話し始めたのに、文字起こしがまだ届いていない数 */
  private untranscribed = 0;
  private isWaitingForReply = false;
  /** まだ言っていない訂正 */
  private correction: string | null = null;

  private silences = 0;
  private silenceTimer?: NodeJS.Timeout;
  private replyTimer?: NodeJS.Timeout;
  /** これより後の話を流し終えたら切る */
  private lastMark = Infinity;
  private readonly timers: NodeJS.Timeout[] = [];
  private runningTools = 0;
  private connects = 0;
  private providerIndex = 0;
  private usage: LiveUsage = {};
  private readonly replyTimes = { count: 0, totalMs: 0, maxMs: 0 };

  constructor(private readonly setup: LiveCallSetup) {
    this.timing = { ...TIMING, ...setup.timing };
  }

  async start(): Promise<void> {
    const { limitMs } = this.setup;
    this.timers.push(
      setTimeout(
        () => void this.wrapUp(),
        Math.max(0, limitMs - this.timing.wrapUpMs),
      ),
      setTimeout(() => void this.end('time_limit'), limitMs),
    );
    const greeting = await this.connect();
    if (greeting) this.say(greeting);
  }

  /** 客の声 */
  hear(pcm: Buffer): void {
    if (this.phase === 'talking') this.model?.hear(pcm);
  }

  /** 線から «ここまで流した» と返ってきた */
  played(mark: string): void {
    const index = this.replies.findIndex((reply) => reply.mark === mark);
    if (index < 0) return;
    const [last] = this.replies.slice(index);
    if (last.text === '' && last.lengthMs > 0) {
      // 文字起こしが、声より遅れて届くことがある
      last.text = ' ';
      setTimeout(() => this.played(mark), 600);
      return;
    }
    this.replies
      .splice(0, index + 1)
      .forEach((reply) => this.settle(reply, false));
    if (this.phase === 'closing' && last.no > this.lastMark)
      return void this.end('finished');
    this.flush();
    this.correct();
    if (this.replies.length === 0) this.watchSilence();
  }

  /**
   * 通話を終える。決まっていない用件は店へ残る。何度呼んでもよい
   * @param reason 記録に残す終わり方
   */
  async end(reason: string): Promise<void> {
    if (this.phase === 'ended') return;
    this.phase = 'ended';
    clearTimeout(this.silenceTimer);
    clearTimeout(this.replyTimer);
    this.timers.forEach(clearTimeout);
    this.takeHeard();
    const nowMs = Date.now();
    this.replies
      .splice(0)
      .forEach((reply) => this.settle(reply, !isHeardOut(reply, nowMs)));
    await this.enqueue(() =>
      this.step((session, env) => runVoiceTool(session, ...END, env), reason),
    ).catch(() => {
      // 保存できなければ、見回り（sweep）が閉じて、途中の用件を店へ残す
    });
    const { provider } = this.model ?? {};
    this.model?.close();
    this.setup.line.close();
    await this.setup.onEnd({
      provider: provider?.protocol.id ?? null,
      model: provider?.model ?? null,
      usage: this.usage,
      replies: this.replyTimes,
      reconnects: Math.max(0, this.connects - 1),
    });
  }

  // ---- モデルとの線 ----

  /**
   * つながるまで、つなぎ先を順に試す。
   * @returns つながったあとに言う文。どれにもつながらなければ null
   */
  private async connect(): Promise<string | null> {
    const { providers, speakingRate } = this.setup;
    const opened = await this.enqueue(() =>
      this.step((session, env) => {
        const isResumed = session.turns.length > 0;
        const draft = isResumed ? summarize(session, env.store) : null;
        return Promise.resolve({
          session,
          result: {
            instructions: liveInstructions(env.store, env.nowMs, {
              speakingRate,
              draft,
            }),
            tools: voiceToolDefinitions(env.store),
            words: (isResumed ? JA.again : JA.greeting(env.store)).text,
          },
        });
      }),
    );
    if (!opened || this.isOver()) return null;
    const { words, ...setup } = opened.result;
    for (; this.connects < MAX_CONNECTS; this.providerIndex += 1) {
      const provider = providers[this.providerIndex % providers.length];
      if (!provider) break;
      this.connects += 1;
      try {
        const model: ModelConnection = await ModelConnection.open(
          provider,
          setup,
          {
            onEvent: (event) => this.model === model && this.on(event),
            onLost: (code) => this.model === model && this.lost(code),
          },
        );
        if (this.isOver()) {
          model.close();
          return null;
        }
        this.model = model;
        return words;
      } catch (error) {
        this.setup.onProblem({
          provider: provider.protocol.id,
          code: error instanceof Error ? error.message : 'unknown',
          stage: 'connect',
        });
      }
    }
    await this.setup.onNoModel();
    await this.end('model_unavailable');
    return null;
  }

  private lost(code: string): void {
    if (this.isOver() || !this.model) return;
    this.setup.onProblem({
      provider: this.model.provider.protocol.id,
      code,
      stage: 'talking',
    });
    this.model.close();
    this.model = null;
    this.interrupt();
    this.isDropping = false;
    if (this.phase === 'closing') return void this.end('finished');
    this.providerIndex += 1;
    this.connect().then(
      (words) => words && this.say(words),
      () => void this.end('error'),
    );
  }

  private say(text: string): void {
    this.isNextNew = true;
    this.isDropping = false;
    clearTimeout(this.silenceTimer);
    this.watchReply();
    this.model?.say(text);
  }

  /** 返事が来ないまま、客を黙って待たせない */
  private watchReply(): void {
    clearTimeout(this.replyTimer);
    if (this.isOver()) return;
    this.replyTimer = setTimeout(
      () => this.lost('no_reply'),
      this.timing.replyMs,
    );
  }

  private isOver(): boolean {
    return this.phase === 'ended';
  }

  private on(event: LiveEvent): void {
    if (this.phase === 'ended') return;
    switch (event.type) {
      case 'audio':
        return this.playAudio(event);
      case 'ai_text':
        if (!this.isDropping) this.replyFor(true).text += event.text;
        return;
      case 'ai_done':
        return this.finishReply();
      case 'caller_speaking':
        this.untranscribed += 1;
        clearTimeout(this.silenceTimer);
        return;
      case 'interrupted':
        return this.interrupt();
      case 'caller_text':
        return this.hearText(event.text, event.isFinal);
      case 'tool_calls':
        return void this.runTools(event.calls);
      case 'usage':
        this.usage = addUsage(this.usage, event.usage);
        return;
      case 'error':
        return this.setup.onProblem({
          provider: this.model!.provider.protocol.id,
          code: event.code,
          stage: 'talking',
        });
      default:
        return;
    }
  }

  // ---- AI の話 ----

  private playAudio({
    base64,
    itemId,
  }: Extract<LiveEvent, { type: 'audio' }>): void {
    if (this.isDropping) return;
    const reply = this.replyFor(false);
    const nowMs = Date.now();
    if (this.isWaitingForReply) {
      this.isWaitingForReply = false;
      const tookMs = nowMs - this.heardAtMs;
      this.replyTimes.count += 1;
      this.replyTimes.totalMs += tookMs;
      this.replyTimes.maxMs = Math.max(this.replyTimes.maxMs, tookMs);
    }
    const startsAtMs = Math.max(nowMs, this.playUntilMs);
    if (reply.lengthMs === 0) reply.startsAtMs = startsAtMs;
    const lengthMs = audioMsOf(base64);
    reply.lengthMs += lengthMs;
    reply.itemId ??= itemId;
    this.playUntilMs = startsAtMs + lengthMs;
    this.setup.line.play(Buffer.from(base64, 'base64'));
  }

  /** いま届いた声・文字が入る話。無ければ始める */
  private replyFor(isText: boolean): Reply {
    const last = this.replies.at(-1);
    // 文字は声より遅れて届くので、声が全部届いた話の続きにもなる
    if (last && !this.isNextNew && (isText || !last.isDone)) return last;
    clearTimeout(this.silenceTimer);
    clearTimeout(this.replyTimer);
    this.takeHeard();
    this.isNextNew = false;
    this.hasAnswered = false;
    this.marks += 1;
    const reply: Reply = {
      no: this.marks,
      mark: `r${this.marks}`,
      text: '',
      itemId: null,
      startsAtMs: Date.now(),
      lengthMs: 0,
      isDone: false,
    };
    this.replies.push(reply);
    return reply;
  }

  private finishReply(): void {
    this.isDropping = false;
    const last = this.replies.at(-1);
    if (last && !last.isDone) {
      last.isDone = true;
      this.setup.line.mark(last.mark);
    } else if (!last) this.watchSilence();
  }

  /** 客が話し始めた。まだ流していない分を捨てる */
  private interrupt(): void {
    if (this.replies.length === 0) return;
    const nowMs = Date.now();
    const last = this.replies.at(-1)!;
    if (!isHeardOut(last, nowMs)) {
      this.setup.line.clear();
      if (last.itemId !== null) {
        const playedMs = Math.max(0, nowMs - last.startsAtMs);
        this.model?.cut(last.itemId, Math.min(last.lengthMs, playedMs));
      }
      this.playUntilMs = nowMs;
      this.isDropping = !last.isDone;
    }
    this.isNextNew = true;
    this.replies
      .splice(0)
      .forEach((reply) => this.settle(reply, !isHeardOut(reply, nowMs)));
    this.flush();
  }

  private settle({ text }: Reply, isInterrupted: boolean): void {
    if (text.trim() !== '')
      this.notes.push({ speaker: 'ai', text: text.trim(), isInterrupted });
  }

  // ---- 客の話 ----

  private hearText(text: string, isFinal: boolean): void {
    clearTimeout(this.silenceTimer);
    if (isFinal) this.untranscribed = Math.max(0, this.untranscribed - 1);
    if (text.trim() === '') return;
    this.silences = 0;
    const nowMs = Date.now();
    if (this.heard === '') this.heardFromMs = nowMs;
    this.heard += text;
    this.heardAtMs = nowMs;
    this.isWaitingForReply = true;
    this.watchReply();
    if (isFinal) {
      this.takeHeard();
      this.flush();
    }
  }

  /** 客のひと続きの言葉を記録へ移す。それより前に始まった AI の話を、先に片付ける */
  private takeHeard(): void {
    if (this.heard === '') return;
    const text = this.heard.trim();
    this.heard = '';
    const before = this.replies.filter(
      ({ startsAtMs }) => startsAtMs <= this.heardFromMs,
    );
    this.replies = this.replies.filter((reply) => !before.includes(reply));
    for (const reply of before)
      this.settle(reply, !isHeardOut(reply, this.heardFromMs));
    this.notes.push({ speaker: 'caller', text });
    this.hasAnswered = true;
  }

  /** 客の返事の文字起こしが届くのを待つ。届かなければ、関所が «返事が無い» と断る */
  private async transcribed(): Promise<void> {
    const untilMs = Date.now() + this.timing.transcriptMs;
    const marksFinalText = this.model?.provider.protocol.marksFinalText;
    const isMissing = () =>
      marksFinalText
        ? this.untranscribed > 0
        : this.heard === ''
          ? !this.hasAnswered
          : Date.now() - this.heardAtMs < 200;
    while (isMissing() && Date.now() < untilMs) await wait(50);
  }

  // ---- 道具 ----

  private async runTools(calls: readonly LiveToolCall[]): Promise<void> {
    clearTimeout(this.silenceTimer);
    clearTimeout(this.replyTimer);
    this.runningTools += 1;
    this.finishReply();
    const { model } = this;
    const replies: LiveToolReply[] = [];
    let end: 'said' | 'connected' | null = null;
    await this.enqueue(async () => {
      if (calls.some(({ name }) => NEEDS_ANSWER.has(name)))
        await this.transcribed();
      this.takeHeard();
      for (const { id, name, args } of calls) {
        // 終わりのあいさつを聞かせてから切る。通話を閉じるのは end
        if (name === END[0] && at(args, 'action') === END[1].action) {
          replies.push({ id, name, response: responseOf(CALL_ENDED) });
          end = 'said';
          continue;
        }
        const done = await this.step((session, env) =>
          runVoiceTool(session, name, args, env),
        );
        const result = done?.result ?? CALL_ENDED;
        replies.push({ id, name, response: responseOf(result) });
        if (!done || done.session.isEnded)
          end = result.code === 'connected' ? 'connected' : 'said';
      }
    }).catch(() => {
      // 書けたか分からない。モデルには «確かめられない» とだけ返し、«取れた» と言わせない
      for (const { id, name } of calls.slice(replies.length))
        replies.push({ id, name, response: responseOf(SYSTEM_DOWN) });
    });
    this.runningTools -= 1;
    if (this.isOver()) return;
    this.setup.onAdvance();
    if (end === 'connected') return void this.end('transferred');
    if (end === 'said') this.closeAfterSpeech();
    // 道具を動かしている間につなぎ直していたら、前の呼び出しの返事は送らない
    if (this.model === model) {
      this.isNextNew = true;
      this.watchReply();
      model?.reply(replies);
    }
  }

  // ---- 沈黙と、終わり ----

  private watchSilence(): void {
    clearTimeout(this.silenceTimer);
    if (this.phase !== 'talking' || this.runningTools > 0) return;
    this.silenceTimer = setTimeout(() => {
      this.silences += 1;
      if (this.silences < MAX_SILENCES) return this.say(JA.noVoice.text);
      this.say(JA.noVoiceEnd.text);
      this.closeAfterSpeech();
    }, this.timing.silenceMs);
  }

  /** 次の話を流し終えたら切る */
  private closeAfterSpeech(): void {
    if (this.phase !== 'talking') return;
    this.phase = 'closing';
    this.lastMark = this.marks;
    const leave = () => {
      // まだ話しているなら、流し終えてから
      if (this.replies.length === 0) return void this.end('finished');
      this.timers.push(setTimeout(leave, this.timing.goodbyeMs));
    };
    this.timers.push(setTimeout(leave, this.timing.goodbyeMs));
  }

  /** 上限の少し前。店の人へつなぐか、伝言を残して終える */
  private async wrapUp(): Promise<void> {
    const untilMs = Date.now() + this.timing.wrapUpMs / 4;
    while (this.replies.length > 0 && Date.now() < untilMs) await wait(200);
    if (this.phase !== 'talking') return;
    const done = await this.enqueue(() =>
      this.step(async (session, env) => {
        const reason = { reason: '通話が長くなったため' };
        const transferred = await runVoiceTool(
          session,
          'transfer_or_end',
          { action: 'transfer', ...reason },
          env,
        );
        if (transferred.result.code === 'connected')
          return { session: transferred.session, result: null };
        const message = await runVoiceTool(
          session,
          'take_message',
          { kind: 'callback', body: reason.reason },
          env,
        );
        return {
          session: message.session,
          result: message.result.ok ? JA.tooLongNoted : JA.tooLongAlone,
        };
      }),
    ).catch(() => null);
    if (this.isOver()) return;
    if (!done?.result) return void this.end('transferred');
    this.say(done.result.text);
    this.closeAfterSpeech();
  }

  // ---- 記録 ----

  private enqueue<T>(work: () => Promise<T>): Promise<T> {
    const done = this.queue.then(work);
    this.queue = done.catch(() => undefined);
    return done;
  }

  /** まだ記録していない言葉を先に書いてから、work を動かす */
  private async step<T>(
    work: (
      session: VoiceSession,
      env: VoiceEnv,
    ) => Promise<{ session: VoiceSession; result: T }>,
    endedReason?: string,
  ) {
    let taken: Note[] = [];
    try {
      return await this.setup.step((session, env) => {
        taken = this.notes.splice(0);
        const noted = taken.reduce(
          (now, note) =>
            note.speaker === 'caller'
              ? noteCallerTurn(now, note.text, env)
              : noteAiTurn(now, note, env),
          session,
        );
        return work(noted, env);
      }, endedReason);
    } catch (error) {
      // 保存できなかった言葉を捨てると、復唱と «はい» の順が狂う。次の 1 回で一緒に書く
      this.notes.unshift(...taken);
      throw error;
    }
  }

  private flush(): void {
    if (this.notes.length === 0) return;
    this.enqueue(async () => {
      if (this.notes.length === 0) return;
      const done = await this.step((session) =>
        Promise.resolve({ session, result: correctionOf(session) }),
      );
      // ほかの画面から切られた
      if (!done && !this.isOver()) void this.end('finished');
      this.setup.onAdvance();
      if (done?.result) {
        this.correction = done.result.text;
        this.correct();
      }
    }).catch(() => undefined);
  }

  /** 書けていない予約を «お取りしました» と言ったままにしない。AI が黙ったところで言い直す */
  private correct(): void {
    const { correction } = this;
    if (correction === null || this.phase !== 'talking') return;
    if (this.replies.length > 0 || this.runningTools > 0) return;
    this.correction = null;
    this.setup.onProblem({
      provider: this.model?.provider.protocol.id ?? 'none',
      code: 'false_claim',
      stage: 'talking',
    });
    this.say(correction);
  }
}

/** 最後まで聞いた話か。atMs は、客が話し始めた（切った）時刻 */
const isHeardOut = (
  { isDone, startsAtMs, lengthMs }: Reply,
  atMs: number,
): boolean => isDone && startsAtMs + lengthMs <= atMs + TAIL_MS;

const END = ['transfer_or_end', { action: 'end' }] as const;
const CALL_ENDED: VoiceToolResult = {
  ok: true,
  code: 'ended',
  say: JA.goodbye,
  data: {},
};
const SYSTEM_DOWN: VoiceToolResult = {
  ok: false,
  code: 'system_down',
  say: JA.systemDown,
  data: { next: 'take_message' },
};

const responseOf = ({ ok, code, say, data }: VoiceToolResult) => ({
  ok,
  code,
  ...(say ? { say: say.text, reading: say.speech } : {}),
  ...data,
});
