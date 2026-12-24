import { type BeforeApplicationShutdown, Injectable } from '@nestjs/common';
import {
  LINE_PATH,
  type StartVoiceCallInput,
  type VoiceConfirmMode,
  type VoiceLiveState,
  type VoiceLiveTicket,
} from '@shared/contracts/voice';
import { createVoiceSession } from '@shared/domain/voice';
import type { WebSocket } from 'ws';
import type { Prisma } from '../../../../../../shared/prisma/client';
import {
  type ActorContext,
  BusinessContextService,
  BusinessTransaction,
  conflict,
  type StoreContext,
  type Tx,
  unavailable,
} from '../../../../core/business';
import { hashSecret, newSecret } from '../../../../core/business/secrets';
import { AppLoggerService } from '../../../../core/logger/logger.service';
import type { CallUsage } from '../voice-call-view';
import { VoiceCallsService } from '../voice-calls.service';
import { confirmModeOf, VoiceStoreService } from '../voice-store.service';
import { VoiceTransfer } from '../voice-transfer';
import { CallLine } from './call-line';
import { costOf, type ProviderRate } from './cost';
import { limitReached, type LiveLimitReason, type LiveUse } from './limits';
import { LiveCall, type LiveReport } from './live-call';
import { LiveConfig } from './live-config';

type StoreRef = Pick<StoreContext, 'storeId' | 'isDemo'>;
type NewCall = {
  id: string;
  channel: 'browser' | 'phone';
  callerPhoneE164: string | null;
  confirmMode: VoiceConfirmMode;
  startedBy: string | null;
  /** 電話の会社が付けた通話の ID */
  providerCallId: string | null;
};

/** 通話を作ってから、音声の線がつながるまで */
const TICKET_MS = 60_000;
/** 上限の件数を数えて行を足すまでを、1 つずつにする */
const LIMIT_LOCK = 2194_01;
const MONTH_ZONE = 'Asia/Tokyo';

/**
 * #2194 音声モデルと話す通話。上限を確かめて始め、線とモデルをつなぎ、使った量を記録する。
 *
 * 【設計】線をつなぐ許しは、通話ごとの 1 回かぎりの合言葉（ticket）で確かめる。DB にはハッシュだけを置き、
 * つながった時点で消す。URL には入れない（通り道の記録に残るため）。最初の知らせの中で受け取る。
 */
@Injectable()
export class LiveCallsService implements BeforeApplicationShutdown {
  private readonly talking = new Set<LiveCall>();

  constructor(
    private readonly transaction: BusinessTransaction,
    private readonly context: BusinessContextService,
    private readonly calls: VoiceCallsService,
    private readonly stores: VoiceStoreService,
    private readonly transfer: VoiceTransfer,
    private readonly config: LiveConfig,
    private readonly logger: AppLoggerService,
  ) {}

  async state(storeId: string): Promise<VoiceLiveState> {
    const { config } = this;
    if (config.providers.length === 0) return 'not_configured';
    const reason = limitReached(
      await this.readUse(this.transaction.db, storeId),
      config.limits,
    );
    return reason ?? 'ready';
  }

  get isMock(): boolean {
    return this.config.isMock;
  }

  /** 画面で試す通話 */
  async openFromBrowser(
    store: StoreContext,
    actor: ActorContext,
    { id, callerPhoneE164 }: StartVoiceCallInput,
  ): Promise<VoiceLiveTicket> {
    if (this.config.providers.length === 0) throw unavailable('NOT_CONFIGURED');
    const { settings } = await this.stores.read(store);
    const opened = await this.open(store, {
      id,
      channel: 'browser',
      callerPhoneE164,
      confirmMode: confirmModeOf(store, settings),
      startedBy: 'userId' in actor ? actor.userId : null,
      providerCallId: null,
    });
    if ('refused' in opened) throw conflict('VOICE_LIMIT_REACHED');
    return {
      url: `${this.config.lineOrigin}${LINE_PATH}/${id}`,
      ticket: opened.ticket,
    };
  }

  /**
   * 通話の行を作る。まだつながっていない同じ通話の 2 回目は、合言葉だけを作り直す
   * @returns 線をつなぐときの合言葉。上限なら、その理由
   */
  async open(
    { storeId }: StoreRef,
    call: NewCall,
  ): Promise<{ ticket: string } | { refused: LiveLimitReason }> {
    const ticket = newSecret('nbl_');
    const nowMs = Date.now();
    const usage: CallUsage = {
      confirmMode: call.confirmMode,
      ticket: { hash: hashSecret(ticket), untilMs: nowMs + TICKET_MS },
    };
    return this.transaction.run(async (tx) => {
      const { count: reopened } = await tx.calls.updateMany({
        where: {
          id: call.id,
          store_id: storeId,
          mode: 'live',
          ended_at: null,
          usage: { path: ['ticket', 'untilMs'], gt: 0 },
        },
        data: { usage },
      });
      if (reopened > 0) return { ticket };
      await tx.$executeRaw`SELECT pg_advisory_xact_lock(${LIMIT_LOCK})`;
      const refused = limitReached(
        await this.readUse(tx, storeId),
        this.config.limits,
      );
      if (refused) return { refused };
      const { count } = await tx.calls.createMany({
        data: {
          id: call.id,
          store_id: storeId,
          channel: call.channel,
          mode: 'live',
          ledger: call.confirmMode === 'test' ? 'mock' : 'real',
          caller_e164: call.callerPhoneE164,
          provider_call_id: call.providerCallId,
          session: createVoiceSession({
            callId: call.id,
            callerPhoneE164: call.callerPhoneE164,
            nowMs,
          }) as unknown as Prisma.InputJsonObject,
          usage,
          started_by: call.startedBy,
          started_at: new Date(nowMs),
        },
        skipDuplicates: true,
      });
      if (count === 0) throw conflict('VOICE_CALL_MOVED_ON');
      return { ticket };
    });
  }

  /** 線がつながった。合言葉が合えば会話を始め、合わなければ false */
  async attach(
    callId: string,
    ticket: string,
    socket: WebSocket,
  ): Promise<boolean> {
    const [row] = await this.transaction.db.$queryRaw<
      {
        store_id: string;
        is_demo: boolean;
        channel: string;
        started_at: Date;
      }[]
    >`
      UPDATE voice.calls c
      SET usage = c.usage - 'ticket'
      FROM business.stores s
      WHERE c.id = ${callId}::uuid
        AND s.id = c.store_id
        AND c.mode = 'live'
        AND c.ended_at IS NULL
        AND c.usage -> 'ticket' ->> 'hash' = ${hashSecret(ticket)}
        AND (c.usage -> 'ticket' ->> 'untilMs')::bigint > ${Date.now()}::bigint
      RETURNING c.store_id, s.is_demo, c.channel, c.started_at`;
    if (!row) return false;
    const store = { storeId: row.store_id, isDemo: row.is_demo };
    const isBrowser = row.channel === 'browser';
    const { settings } = await this.stores.read(store);
    const call: LiveCall = new LiveCall({
      line: new CallLine(socket, {
        onAudio: (pcm) => call.hear(pcm),
        onPlayed: (mark) => call.played(mark),
        onClose: () => void call.end('hung_up'),
      }),
      providers: this.config.providers,
      speakingRate: settings.speakingRate,
      timing: this.config.timing,
      limitMs: this.config.limits.callMinutes * 60_000,
      step: (work, endedReason) =>
        this.context.runAs({ kind: 'voice_ai', callId }, () =>
          this.calls.step(store, callId, work, endedReason),
        ),
      onAdvance: () => {
        if (isBrowser) sendJson(socket, { event: 'call:advanced' });
      },
      onNoModel: async () => {
        if (isBrowser) sendJson(socket, { event: 'call:unavailable' });
        else await this.transfer.takeOver(callId);
      },
      onProblem: (problem) =>
        this.logger.warn('VoiceModelProblem', 'LiveCall', {
          callId,
          ...problem,
        }),
      onEnd: (report) => {
        this.talking.delete(call);
        return this.record(callId, report);
      },
    });
    this.talking.add(call);
    void call.start().catch((error: unknown) => {
      this.logger.error('VoiceCallFailed', 'LiveCall', {
        callId,
        name: error instanceof Error ? error.name : 'unknown',
      });
      void call.end('error');
    });
    return true;
  }

  /** 止める前に、話している通話を閉じる（途中の用件は店へ残る） */
  async beforeApplicationShutdown(): Promise<void> {
    await Promise.allSettled(
      [...this.talking].map((call) => call.end('server_stopped')),
    );
  }

  private async readUse(db: Tx, storeId: string): Promise<LiveUse> {
    const { callMinutes } = this.config.limits;
    const [[count], costs] = await Promise.all([
      db.$queryRaw<{ today: number; minutes: number }[]>`
        SELECT
          (count(*) FILTER (
            WHERE c.store_id = ${storeId}::uuid
              AND c.started_at >= date_trunc('day', now(), ${MONTH_ZONE})
          ))::int AS today,
          -- まだ話している通話は、上限まで話すものとして数える
          COALESCE(sum(LEAST(
            ${callMinutes}::float8,
            COALESCE(
              EXTRACT(EPOCH FROM c.ended_at - c.started_at)::float8 / 60,
              ${callMinutes}::float8
            )
          )), 0)::float8 AS minutes
        FROM voice.calls c
        WHERE c.mode = 'live'
          AND c.started_at >= date_trunc('month', now(), ${MONTH_ZONE})`,
      db.$queryRaw<{ currency: string; milli: number }[]>`
        SELECT c.cost_currency AS currency, sum(c.cost_milli)::float8 AS milli
        FROM voice.calls c
        WHERE c.cost_milli IS NOT NULL
          AND c.started_at >= date_trunc('month', now(), ${MONTH_ZONE})
        GROUP BY c.cost_currency`,
    ]);
    return {
      callsToday: count.today,
      minutesThisMonth: count.minutes,
      costMilliThisMonth: Object.fromEntries(
        costs.map(({ currency, milli }) => [currency, milli]),
      ),
    };
  }

  /** 使った量と、返事の速さ。通話が終わったあとに書く */
  private async record(callId: string, report: LiveReport): Promise<void> {
    const { provider, model, usage, replies, reconnects } = report;
    const { db } = this.transaction;
    const call = await db.calls.findUnique({
      where: { id: callId },
      select: { started_at: true, ended_at: true },
    });
    const minutes = call
      ? ((call.ended_at ?? new Date()).getTime() - call.started_at.getTime()) /
        60_000
      : 0;
    const cost =
      provider && model
        ? costOf(
            { usage, minutes },
            await this.readRates(provider, model),
            new Date().toISOString().slice(0, 10),
          )
        : null;
    await db.$executeRaw`
      UPDATE voice.calls
      SET provider = ${provider},
          model = ${model},
          usage = usage || ${JSON.stringify({ live: usage, reconnects })}::jsonb,
          latency = latency || ${JSON.stringify({ replies })}::jsonb,
          cost_milli = ${cost?.costMilli ?? null}::bigint,
          cost_currency = ${cost?.currency ?? null}
      WHERE id = ${callId}::uuid`;
  }

  private async readRates(
    provider: string,
    model: string,
  ): Promise<ProviderRate[]> {
    const rows = await this.transaction.db.provider_rates.findMany({
      where: { provider, model },
    });
    return rows.map(({ meter, unit, amount, currency, effective_from }) => ({
      meter,
      unit,
      currency,
      amount: Number(amount),
      effectiveFrom: effective_from.toISOString().slice(0, 10),
    }));
  }
}

const sendJson = (socket: WebSocket, message: object) => {
  if (socket.readyState === socket.OPEN) socket.send(JSON.stringify(message));
};
