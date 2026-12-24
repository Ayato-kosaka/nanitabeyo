import { randomUUID } from 'node:crypto';
import { Injectable } from '@nestjs/common';
import type {
  RateVoiceCallInput,
  StartVoiceCallInput,
  VoiceCall,
  VoiceCallList,
  VoiceCallListInput,
  VoiceTurnInput,
} from '@shared/contracts/voice';
import {
  converse,
  createVoiceSession,
  summarize,
  type ConverseResult,
  type VoiceEvent,
  type VoiceSession,
} from '@shared/domain/voice';
import { Prisma } from '../../../../../shared/prisma/client';
import {
  type ActorContext,
  BusinessTransaction,
  conflict,
  notFound,
  type StoreContext,
  type Tx,
} from '../../../core/business';
import { uuidFrom } from '../../../core/business/content-hash';
import {
  CALL_DETAIL,
  CALL_ROW,
  type CallUsage,
  toCall,
  toSummary,
} from './voice-call-view';
import { type LedgerStep, VoiceLedgers } from './voice-ledger';
import {
  confirmModeOf,
  type VoiceProfile,
  VoiceStoreService,
} from './voice-store.service';

type StoreRef = Pick<StoreContext, 'storeId' | 'isDemo'>;
/** 会話を進めてよいのは、同時に 1 つだけ。取った人だけが保存できる */
type Claim = {
  callId: string;
  lockNo: number;
  session: VoiceSession;
  isDryRun: boolean;
  usage: CallUsage;
};
type ClaimRow = {
  lock_no: number;
  session: VoiceSession;
  ledger: string;
  usage: CallUsage;
};

/** 1 回の発話の処理がこれより長く返らなければ、止まったとみなして次の人に渡す */
const TURN_LEASE_MS = 30_000;
/** 前の発話の処理が終わるのを待つ長さ */
const TURN_WAIT_MS = 10_000;
/** 閉じられないまま残った通話を、切れたことにする長さ。会話は長くても 10 分で終わる */
const ABANDONED_AFTER_MS = 20 * 60_000;
const DAY_MS = 24 * 60 * 60_000;

const wait = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));
const json = (value: unknown) => value as Prisma.InputJsonValue;

/**
 * #2194 電話の AI の通話。始める・進める・切る・記録を見る。
 *
 * 【設計】会話の途中の状態は `voice.calls.session` にだけ置く。端末からは «何と言ったか» しか受け取らないので、
 * 予約の中身を書き換えて送っても、復唱と «はい» を通らないかぎり台帳に届かない。
 */
@Injectable()
export class VoiceCallsService {
  constructor(
    private readonly transaction: BusinessTransaction,
    private readonly stores: VoiceStoreService,
    private readonly ledgers: VoiceLedgers,
  ) {}

  // ---- 記録を見る ----

  async list(
    store: StoreContext,
    { cursor, limit, outcome }: VoiceCallListInput,
  ): Promise<VoiceCallList> {
    await this.closeLeft(store.storeId);
    const rows = await this.transaction.db.calls.findMany({
      where: {
        store_id: store.storeId,
        ...(outcome?.length ? { outcome: { in: [...outcome] } } : {}),
      },
      select: CALL_ROW,
      orderBy: [{ started_at: 'desc' }, { id: 'desc' }],
      take: limit + 1,
      ...(cursor ? { cursor: { id: cursor }, skip: 1 } : {}),
    });
    const items = rows.slice(0, limit);
    return {
      items: items.map((row) => toSummary(row, store.permissions)),
      nextCursor: rows.length > limit ? (items.at(-1)?.id ?? null) : null,
    };
  }

  get(store: StoreContext, callId: string): Promise<VoiceCall> {
    return this.view(store, callId, null);
  }

  async rate(
    store: StoreContext,
    callId: string,
    { rating, note }: RateVoiceCallInput,
  ): Promise<VoiceCall> {
    const { count } = await this.transaction.db.calls.updateMany({
      where: { id: callId, store_id: store.storeId, purged_at: null },
      data: { rating, rating_note: note },
    });
    if (count === 0) throw notFound('NOT_FOUND');
    return this.view(store, callId, null);
  }

  // ---- 会話 ----

  /** 同じ ID の 2 回目は、もう始まっている通話を返す */
  async start(
    store: StoreContext,
    actor: ActorContext,
    { id, callerPhoneE164 }: StartVoiceCallInput,
  ): Promise<VoiceCall> {
    const profile = await this.stores.read(store);
    // 台帳に書くのは練習用の店だけ。ほかの店では、空きを本物から読んで «書かないお試し» にする
    const confirmMode = confirmModeOf(store, profile.settings);
    const nowMs = Date.now();
    const usage: CallUsage = { confirmMode };
    const claim: Claim = {
      callId: id,
      lockNo: 0,
      session: createVoiceSession({ callId: id, callerPhoneE164, nowMs }),
      isDryRun: confirmMode === 'test',
      usage,
    };
    const { result } = await this.converse(
      store,
      claim,
      { type: 'start' },
      profile,
    );
    await this.transaction.run(async (tx) => {
      const { count } = await tx.calls.createMany({
        data: {
          id,
          store_id: store.storeId,
          channel: 'browser',
          mode: 'rule',
          ledger: claim.isDryRun ? 'mock' : 'real',
          caller_e164: callerPhoneE164,
          session: json(result.session),
          usage,
          started_by: 'userId' in actor ? actor.userId : null,
          started_at: new Date(nowMs),
        },
        skipDuplicates: true,
      });
      if (count > 0) await saveTurns(tx, claim, result.session);
    });
    return this.view(store, id, profile, result);
  }

  async say(
    store: StoreContext,
    callId: string,
    input: VoiceTurnInput,
  ): Promise<VoiceCall> {
    const claim = await this.claim(store.storeId, callId, input.requestId);
    // もう終わっている・同じ発話の送り直し。いまの状態を返す
    if (!claim) return this.view(store, callId, null);
    const event: VoiceEvent =
      input.event === 'silence'
        ? { type: 'silence' }
        : {
            type: 'heard',
            text: input.text,
            alternatives: input.alternatives,
            cutIn: input.cutIn,
          };
    const { result, profile } = await this.withClaim(claim, async () => {
      if (claim.session.turns.length !== input.afterSeq) {
        throw conflict('VOICE_CALL_MOVED_ON');
      }
      return this.advance(store, claim, event, input.requestId);
    });
    return this.view(store, callId, profile, result);
  }

  /** 電話を切る。決まっていない用件は、番号と一緒に店の受付箱へ残る */
  async end(store: StoreContext, callId: string): Promise<VoiceCall> {
    const claim = await this.claim(store.storeId, callId, null);
    if (claim) await this.hangUp(store, claim);
    return this.view(store, callId, null);
  }

  // ---- 片付け ----

  /** 切られないまま残った通話を閉じ、保存期間を過ぎた会話を消す。何度呼んでもよい */
  async sweep(): Promise<{ closed: number; purged: number }> {
    return { closed: await this.closeLeft(), purged: await this.purge() };
  }

  private async closeLeft(storeId?: string): Promise<number> {
    const left = await this.transaction.db.calls.findMany({
      where: {
        store_id: storeId,
        ended_at: null,
        purged_at: null,
        started_at: { lt: new Date(Date.now() - ABANDONED_AFTER_MS) },
      },
      select: {
        id: true,
        store_id: true,
        stores: { select: { is_demo: true } },
      },
      orderBy: { started_at: 'asc' },
      take: 50,
    });
    let closed = 0;
    for (const { id, store_id, stores } of left) {
      const claim = await this.claim(store_id, id, null);
      if (!claim) continue;
      await this.hangUp({ storeId: store_id, isDemo: stores.is_demo }, claim);
      closed += 1;
    }
    return closed;
  }

  private async purge(): Promise<number> {
    return this.transaction.run(async (tx) => {
      const rows = await tx.calls.findMany({
        where: { purge_after: { lte: new Date() }, purged_at: null },
        select: { id: true },
        orderBy: { purge_after: 'asc' },
        take: 200,
      });
      if (rows.length === 0) return 0;
      const ids = rows.map(({ id }) => id);
      const ofCalls = { call_id: { in: ids } };
      await tx.readbacks.deleteMany({ where: ofCalls });
      await tx.turns.deleteMany({ where: ofCalls });
      await tx.tool_calls.deleteMany({ where: ofCalls });
      await tx.calls.updateMany({
        where: { id: { in: ids } },
        data: {
          session: Prisma.DbNull,
          summary: null,
          caller_e164: null,
          rating_note: null,
          audio_path: null,
          purged_at: new Date(),
        },
      });
      return ids.length;
    });
  }

  // ---- 中身 ----

  private hangUp(store: StoreRef, claim: Claim) {
    return this.withClaim(claim, () =>
      this.advance(store, claim, { type: 'hangup' }, null),
    );
  }

  private async advance(
    store: StoreRef,
    claim: Claim,
    event: VoiceEvent,
    requestId: string | null,
  ) {
    const startedMs = performance.now();
    const profile = await this.stores.read(store);
    const { result, steps } = await this.converse(store, claim, event, profile);
    await this.save(claim, profile, result.session, steps, {
      requestId,
      tookMs: Math.round(performance.now() - startedMs),
    });
    return { result, profile };
  }

  private async converse(
    { storeId }: StoreRef,
    claim: Claim,
    event: VoiceEvent,
    profile: VoiceProfile,
  ): Promise<{ result: ConverseResult; steps: readonly LedgerStep[] }> {
    const nowMs = Date.now();
    const ledger = this.ledgers.open(
      { storeId, callId: claim.callId, isDryRun: claim.isDryRun },
      profile,
    );
    const result = await converse(claim.session, event, {
      store: { ...profile.store, confirmMode: claim.usage.confirmMode },
      ledger,
      nowMs,
      newId: randomUUID,
      canTransfer: this.stores.isTransferOpen(profile, nowMs),
    });
    return { result, steps: ledger.steps };
  }

  /**
   * 会話を進める番を取る。2 つの発話が同時に届いても、片方が終わってからもう片方が進む。
   * @returns 通話が終わっている・この発話をもう処理したときは null
   */
  private async claim(
    storeId: string,
    callId: string,
    requestId: string | null,
  ): Promise<Claim | null> {
    const untilMs = Date.now() + TURN_WAIT_MS;
    for (;;) {
      const nowMs = Date.now();
      const [row] = await this.transaction.db.$queryRaw<ClaimRow[]>`
        UPDATE voice.calls
        SET lock_no = lock_no + 1,
            latency = latency || jsonb_build_object('busyUntilMs', ${nowMs + TURN_LEASE_MS}::bigint)
        WHERE id = ${callId}::uuid
          AND store_id = ${storeId}::uuid
          AND ended_at IS NULL
          AND session IS NOT NULL
          AND COALESCE((latency ->> 'busyUntilMs')::bigint, 0) <= ${nowMs}::bigint
          AND latency ->> 'lastRequestId' IS DISTINCT FROM ${requestId ?? ''}
        RETURNING lock_no, session, ledger, usage`;
      if (row) {
        return {
          callId,
          lockNo: row.lock_no,
          session: row.session,
          isDryRun: row.ledger === 'mock',
          usage: row.usage,
        };
      }
      const call = await this.transaction.db.calls.findFirst({
        where: { id: callId, store_id: storeId },
        select: { ended_at: true, session: true, latency: true },
      });
      if (!call) throw notFound('NOT_FOUND');
      const { lastRequestId } = call.latency as { lastRequestId?: string };
      if (
        call.ended_at !== null ||
        call.session === null ||
        (requestId !== null && lastRequestId === requestId)
      ) {
        return null;
      }
      if (nowMs >= untilMs) throw conflict('TRY_AGAIN');
      await wait(150);
    }
  }

  /** 途中で失敗したら、番を返す。会話の状態は前の発話のまま残るので、同じ発話を送り直せる */
  private async withClaim<T>(claim: Claim, work: () => Promise<T>): Promise<T> {
    try {
      return await work();
    } catch (error) {
      await this.transaction.db.$executeRaw`
        UPDATE voice.calls SET latency = latency - 'busyUntilMs'
        WHERE id = ${claim.callId}::uuid AND lock_no = ${claim.lockNo}`;
      throw error;
    }
  }

  private async save(
    claim: Claim,
    profile: VoiceProfile,
    session: VoiceSession,
    steps: readonly LedgerStep[],
    turn: { requestId: string | null; tookMs: number },
  ): Promise<void> {
    const { callId, lockNo } = claim;
    const endedAt = session.isEnded ? new Date() : null;
    const reservationId = session.written.at(-1)?.reservationId ?? null;
    const summary = summarize(session, profile.store).slice(0, 500) || null;
    const purgeAfter = new Date(
      Date.now() + profile.settings.transcriptDays * DAY_MS,
    );
    await this.transaction.run(async (tx) => {
      // 用件は、分かったあとに空へ戻っても消さない（何の電話だったかを一覧で数える）
      const count = await tx.$executeRaw`
        UPDATE voice.calls
        SET session = ${JSON.stringify(session)}::jsonb,
            purpose = COALESCE(${session.purpose}, purpose),
            outcome = ${endedAt ? session.outcome : null},
            ended_reason = ${endedAt ? (turn.requestId ? 'finished' : 'hung_up') : null},
            reservation_id = COALESCE(${reservationId}::uuid, reservation_id),
            summary = ${summary},
            ended_at = ${endedAt},
            purge_after = ${endedAt ? purgeAfter : null},
            latency = (latency - 'busyUntilMs') || jsonb_build_object(
              'lastRequestId', COALESCE(${turn.requestId}, latency ->> 'lastRequestId'),
              'turns', COALESCE((latency ->> 'turns')::int, 0) + 1,
              'totalMs', COALESCE((latency ->> 'totalMs')::int, 0) + ${turn.tookMs}::int,
              'maxMs', GREATEST(COALESCE((latency ->> 'maxMs')::int, 0), ${turn.tookMs}::int))
        WHERE id = ${callId}::uuid AND lock_no = ${lockNo}`;
      if (count === 0) throw conflict('TRY_AGAIN');
      await saveTurns(tx, claim, session);
      await saveReadbacks(tx, claim, session);
      await saveSteps(tx, callId, steps);
    });
  }

  /** @param said いま進めた会話。渡すと、新しく話した文に読み上げ用の読みを付ける */
  private async view(
    store: StoreContext,
    callId: string,
    profile: VoiceProfile | null,
    said?: ConverseResult,
  ): Promise<VoiceCall> {
    const row = await this.transaction.db.calls.findFirst({
      where: { id: callId, store_id: store.storeId },
      select: CALL_DETAIL,
    });
    if (!row) throw notFound('NOT_FOUND');
    const isTalking = row.ended_at === null && row.session !== null;
    const names =
      profile?.store ??
      (isTalking
        ? (await this.stores.read(store)).store
        : { seatTypes: [], courses: [] });
    return toCall(row, names, store.permissions, said && speechOf(said));
  }
}

/** 発言の番号 → 読み。いま話した文は、会話の最後の AI の発言と順に対応する */
function speechOf({ session, lines }: ConverseResult): Map<number, string> {
  const spoken = session.turns
    .filter(({ speaker }) => speaker === 'ai')
    .slice(-lines.length || Infinity);
  return new Map(
    spoken.map(({ seq }, index) => [seq, lines[index]?.speech ?? '']),
  );
}

const turnId = (callId: string, seq: number) => uuidFrom(callId, 'turn', seq);

async function saveTurns(tx: Tx, claim: Claim, session: VoiceSession) {
  const { callId } = claim;
  const before = new Map(claim.session.turns.map((turn) => [turn.seq, turn]));
  await tx.turns.createMany({
    data: session.turns
      .filter(({ seq }) => !before.has(seq))
      .map((turn) => ({
        id: turnId(callId, turn.seq),
        call_id: callId,
        seq: turn.seq,
        speaker: turn.speaker,
        text: turn.text,
        is_interrupted: turn.isInterrupted,
        started_ms: Math.max(0, turn.atMs - session.startedMs),
      })),
    skipDuplicates: true,
  });
  const cut = session.turns.filter(
    ({ seq, isInterrupted }) =>
      isInterrupted && before.get(seq)?.isInterrupted === false,
  );
  if (cut.length === 0) return;
  await tx.turns.updateMany({
    where: { call_id: callId, seq: { in: cut.map(({ seq }) => seq) } },
    data: { is_interrupted: true },
  });
}

/** 復唱と、それへの返事。まだ話していない復唱は残さない */
async function saveReadbacks(tx: Tx, claim: Claim, session: VoiceSession) {
  const { callId } = claim;
  const before = new Map(
    claim.session.readbacks.map(({ id, status }) => [id, status]),
  );
  for (const readback of session.readbacks) {
    const { id, status } = readback;
    if (status === 'prepared' || before.get(id) === status) continue;
    const answered = {
      status,
      accepted_turn_id:
        readback.acceptedSeq === null
          ? null
          : turnId(callId, readback.acceptedSeq),
    };
    await tx.readbacks.upsert({
      where: { id },
      create: {
        id,
        call_id: callId,
        kind: readback.kind,
        snapshot: json(readback.snapshot),
        text: readback.text,
        ...answered,
      },
      update: answered,
      select: { id: true },
    });
  }
}

async function saveSteps(tx: Tx, callId: string, steps: readonly LedgerStep[]) {
  if (steps.length === 0) return;
  const { _max } = await tx.tool_calls.aggregate({
    where: { call_id: callId },
    _max: { seq: true },
  });
  await tx.tool_calls.createMany({
    data: steps.map(({ isOk, latencyMs, ...step }, index) => ({
      ...step,
      call_id: callId,
      seq: (_max.seq ?? 0) + index + 1,
      is_ok: isOk,
      latency_ms: latencyMs,
    })),
  });
}
