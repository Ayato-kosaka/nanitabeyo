import { randomUUID } from 'node:crypto';
import { Injectable } from '@nestjs/common';
import type { MutationCode } from '@shared/contracts/errors';
import type { BookingChannel } from '@shared/domain/availability';
import {
  type LedgerCommand,
  targetReservationId,
} from '@shared/domain/ledger/commands';
import type { LedgerContext } from '@shared/domain/ledger/decide';
import { type Reconciled, reconcile } from '@shared/domain/ledger/merge';
import { changeLogOf } from '@shared/domain/ledger/patch';
import type {
  LedgerReason,
  LedgerWarning,
} from '@shared/domain/ledger/reasons';
import type {
  InboxItem,
  LedgerEvent,
  LedgerState,
  PatchOp,
  Reservation,
} from '@shared/domain/ledger/types';
import type { Prisma } from '../../../../shared/prisma/client';
import { type ActorContext, toEventActor } from '../business/actor';
import { BusinessContextService } from '../business/business-context';
import { BusinessTransaction, type Tx } from '../business/business-transaction';
import { contentHash } from '../business/content-hash';
import { readDbError } from '../business/db-error';
import { newHumanCode } from '../business/secrets';
import { LedgerRepository } from './ledger.repository';
import { LedgerSignal } from './ledger-signal';
import {
  enqueueOutbox,
  type LedgerWritten,
  OutboxDispatcher,
  OutboxRegistry,
} from './outbox';

export type LedgerWriteInput = {
  storeId: string;
  /**
   * 1 回だけ効かせるための鍵（UUID）。送り直しでは同じ値を渡す。
   * 客のページは画面が作った鍵、外部のシステムは «接続 + 相手の予約番号 + 版» から決まる UUID を使う。
   */
  mutationId: string;
  /** どの営業日の台帳に当てるか（予約を別の日へ動かすときは、動かした先） */
  serviceDate: string;
  command: LedgerCommand;
  /** 操作の相手のほかに、ほかの日の予約でも必ず読み込むもの（#2393 2 件の予約を 1 回でまとめる） */
  reservationIds?: readonly string[];
  /** 店の人・店の中の自動の処理は staff。客のページは web、提携サイトは media */
  channel: BookingChannel;
  /** 省くと、いまの操作の人（BusinessContextService） */
  actor?: ActorContext;
  /** 押した時刻。省くと今 */
  occurredMs?: number;
  deviceSeq?: number | null;
  /** 切れていた端末から後で届いた操作。客ともう約束しているので、満席でも断らない */
  isReplay?: boolean;
  /**
   * 台帳と一緒に、自分の表も書く（予約の鍵・同意の記録）。同じトランザクションなので、片方だけ残ることがない。
   * 断ったとき・何も変わらなかったとき・同じ鍵の 2 回目には呼ばない。ここで外部を呼ばない
   */
  alongside?: (tx: Tx, written: LedgerWritten) => Promise<void>;
  /**
   * 操作 1 つに書けない判定。POS の伝票は «いまの姿» で届き、来店・卓の移動・会計が 1 通に入る。
   * 規則は shared/domain に置き、ここには渡すだけ。このとき `command` は記録に残す代表の操作になり、
   * `alongside` は台帳が変わらなくても呼ぶ（伝票の番号は必ず進める）
   */
  judge?: (
    tx: Tx,
    state: LedgerState,
    ctx: LedgerContext,
  ) => Promise<Reconciled>;
};

export type LedgerWriteResult = {
  outcome: Reconciled['outcome'];
  /** ok / unassigned / id_reused など。断ったときは理由の code */
  code: MutationCode;
  reason: LedgerReason | null;
  warnings: readonly LedgerWarning[];
  /** 取り込んだ後の番号。断ったときは null */
  seq: number | null;
  /** 同じ鍵の 2 回目。1 回目の結果をそのまま返した */
  isRepeat: boolean;
};

type Stored = Pick<LedgerWriteResult, 'code' | 'reason' | 'warnings' | 'seq'>;
type Prepared = LedgerWriteInput & {
  actor: ActorContext;
  nowMs: number;
  occurredMs: number;
  /** 直す前の、呼んだ側が言ってきた時刻 */
  claimedMs: number | undefined;
};

/**
 * #2194 台帳への書き込みの、ただ 1 つの入口。画面・客のページ・AI・提携サイト・自動配席の全部がここを通る。
 *
 * 【設計】1 つの操作 = 1 つのトランザクション。中の順番は変えない。
 *   店の行をロック → 同じ鍵が済んでいないか → 1 日ぶんを読む → 判定（shared/domain/ledger）
 *   → 行を書く → 履歴 → 番号 → 外へ送るもの → 鍵と結果
 * どこで落ちても全部が無かったことになる。確定したあとに、合図と送信を «待たずに» 始める。
 */
@Injectable()
export class LedgerWriter {
  constructor(
    private readonly transaction: BusinessTransaction,
    private readonly ledger: LedgerRepository,
    private readonly context: BusinessContextService,
    private readonly outbox: OutboxRegistry,
    private readonly dispatcher: OutboxDispatcher,
    private readonly signal: LedgerSignal,
  ) {}

  async write(input: LedgerWriteInput): Promise<LedgerWriteResult> {
    const nowMs = Date.now();
    const prepared: Prepared = {
      ...input,
      actor: input.actor ?? this.context.currentActor(),
      nowMs,
      occurredMs: plausibleMs(input.occurredMs, nowMs),
      claimedMs: input.occurredMs,
    };
    const result = await this.transaction.run((tx) =>
      this.writeIn(tx, prepared),
    );
    if (result.seq !== null && !result.isRepeat) {
      this.announce(input.storeId, result.seq);
    }
    return result;
  }

  /**
   * 台帳の外の処理（取り込み・通話・決済）が、受信箱に «人が確かめること» を 1 件置く。
   * 同じトランザクションで自分の表も書けるように tx を受ける。確定したら `announce` を呼ぶこと。
   */
  async addInboxItem(
    tx: Tx,
    storeId: string,
    item: Pick<InboxItem, 'kind' | 'payload'> & {
      id?: string;
      reservationId?: string | null;
    },
  ): Promise<number> {
    const id = item.id ?? randomUUID();
    const row: InboxItem = {
      id,
      kind: item.kind,
      payload: item.payload,
      reservationId: item.reservationId ?? null,
      status: 'open',
      handledBy: null,
      handledName: null,
      handledMs: null,
      createdMs: Date.now(),
    };
    const seq = await this.ledger.lockStore(tx, storeId);
    await this.ledger.applyPatch(tx, storeId, [
      { table: 'inbox_items', op: 'insert', row },
    ]);
    return this.ledger.writeChangeLog(tx, storeId, seq, [
      { entity: 'inbox', entityId: id, op: 'upsert', serviceDate: null },
    ]);
  }

  /** `addInboxItem` で置いたものを、台帳の外の処理が直す・下ろす。確定したら `announce` を呼ぶこと */
  async changeInboxItem(
    tx: Tx,
    storeId: string,
    id: string,
    change: (
      item: InboxItem,
    ) => Partial<
      Pick<
        InboxItem,
        'payload' | 'status' | 'handledBy' | 'handledName' | 'handledMs'
      >
    >,
  ): Promise<number | null> {
    const seq = await this.ledger.lockStore(tx, storeId);
    const [item] = await this.ledger.readRows(tx, storeId, 'inbox_items', [id]);
    if (!item) return null;
    await this.ledger.applyPatch(tx, storeId, [
      { table: 'inbox_items', op: 'update', id, set: change(item) },
    ]);
    return this.ledger.writeChangeLog(tx, storeId, seq, [
      { entity: 'inbox', entityId: id, op: 'upsert', serviceDate: null },
    ]);
  }

  /**
   * 卓・フロア・コース・営業時間・受付の規則を直した。届いた端末は 1 日ぶんを丸ごと取り直す。
   * 直すトランザクションの **最初に** 呼び（店の行をロックする）、確定したら `announce` を呼ぶこと。
   */
  async noteStructureChange(
    tx: Tx,
    storeId: string,
    entity: 'table' | 'course',
    entityId: string,
  ): Promise<number> {
    const seq = await this.ledger.lockStore(tx, storeId);
    return this.ledger.writeChangeLog(tx, storeId, seq, [
      { entity, entityId, op: 'upsert', serviceDate: null },
    ]);
  }

  /**
   * 決済の側が、予約の «お金の状態» と期限だけを書く。予約の状態・席・客の情報には触らない。
   * 変わらなければ null。確定したら `announce` を呼ぶこと。
   */
  async notePayment(
    tx: Tx,
    storeId: string,
    reservationId: string,
    set: Partial<
      Pick<
        Reservation,
        'paymentStatus' | 'isDisputed' | 'holdExpiresMs' | 'requestExpiresMs'
      >
    >,
  ): Promise<number | null> {
    const seq = await this.ledger.lockStore(tx, storeId);
    const [row] = await this.ledger.readRows(tx, storeId, 'reservations', [
      reservationId,
    ]);
    if (!row) return null;
    const changed = Object.entries(set).filter(
      ([key, value]) => row[key as keyof Reservation] !== value,
    );
    if (changed.length === 0) return null;
    const nowMs = Date.now();
    await this.ledger.applyPatch(tx, storeId, [
      {
        table: 'reservations',
        op: 'update',
        id: reservationId,
        set: {
          ...Object.fromEntries(changed),
          updatedMs: nowMs,
          lockNo: row.lockNo + 1,
        },
      },
    ]);
    // 版 1 つに履歴 1 件。切れていた端末の操作と付き合わせるときに数える
    await this.ledger.writeEvents(tx, storeId, null, [
      {
        batchId: randomUUID(),
        entity: 'reservation',
        entityId: reservationId,
        kind: 'changed',
        changes: Object.fromEntries(
          changed.map(([key, to]) => [
            key,
            { from: row[key as keyof Reservation], to },
          ]),
        ),
        actor: { kind: 'system', id: null, name: null },
        occurredMs: nowMs,
      },
    ]);
    return this.ledger.writeChangeLog(tx, storeId, seq, [
      {
        entity: 'reservation',
        entityId: reservationId,
        op: 'upsert',
        serviceDate: row.serviceDate,
      },
    ]);
  }

  /** 確定したことを端末へ知らせ、積んだものを送り始める。どちらも待たず、失敗しても操作は成功のまま */
  announce(storeId: string, seq: number): void {
    void this.signal.changed(storeId, seq).catch(() => undefined);
    this.dispatcher.kick();
  }

  private async writeIn(tx: Tx, input: Prepared): Promise<LedgerWriteResult> {
    const { storeId } = input;
    const seq = await this.ledger.lockStore(tx, storeId);
    const payloadHash = contentHash([input.serviceDate, input.command]);
    const repeated = await this.findRepeated(tx, input, payloadHash);
    if (repeated) return repeated;

    const command = await this.withFreeCode(tx, storeId, input.command);
    const target = targetReservationId(command);
    const batchEvents =
      command.type === 'batch.undo'
        ? await this.ledger.readBatchEvents(tx, storeId, command.batchId)
        : undefined;
    // 別の日へ動かす予約・別の日へ動かしたのを戻す予約は、この日の読み込みに入っていない
    const others = (batchEvents ?? []).flatMap((event) =>
      event.entity === 'reservation' ? [event.entityId] : [],
    );
    const targets = [
      ...(target ? [target] : others),
      ...(input.reservationIds ?? []),
    ];
    const before = await this.ledger.loadState(
      tx,
      storeId,
      input.serviceDate,
      seq,
      [
        ...targets,
        ...(await this.ledger.readOverlapMates(tx, storeId, targets)),
      ],
      inboxTargetsOf(command, batchEvents),
    );
    const ctx = await this.contextOf(tx, input, command, before, batchEvents);
    const reconciled = input.judge
      ? await input.judge(tx, before, ctx)
      : reconcile(before, command, ctx);
    if (!reconciled.decision.ok) {
      return this.finish(tx, input, payloadHash, {
        outcome: 'rejected',
        code: reconciled.code,
        reason: reconciled.decision.reason,
      });
    }
    const { patch, events, warnings, state: after } = reconciled.decision;
    const refused = await this.applyOrRefuse(tx, storeId, patch);
    if (refused) {
      return this.finish(tx, input, payloadHash, {
        outcome: 'rejected',
        code: refused.code,
        reason: refused,
      });
    }
    await this.ledger.writeEvents(tx, storeId, deviceIdOf(input.actor), events);
    const nextSeq = await this.ledger.writeChangeLog(
      tx,
      storeId,
      seq,
      changeLogOf(before, after, patch),
    );
    if (patch.length > 0 || input.judge) {
      const { actor, mutationId } = input;
      const written: LedgerWritten = {
        storeId,
        mutationId,
        command,
        actor,
        before,
        after,
        patch,
        events,
      };
      await input.alongside?.(tx, written);
      await enqueueOutbox(tx, storeId, await this.outbox.planAll(written, tx));
    }
    return this.finish(tx, input, payloadHash, {
      outcome: reconciled.outcome,
      code: reconciled.code,
      warnings,
      seq: nextSeq,
    });
  }

  /** 同じ鍵が済んでいれば 1 回目の結果。中身が違えば断る（鍵の使い回し） */
  private async findRepeated(
    tx: Tx,
    input: Prepared,
    payloadHash: string,
  ): Promise<LedgerWriteResult | null> {
    const row = await tx.client_mutations.findUnique({
      where: {
        store_id_mutation_id: {
          store_id: input.storeId,
          mutation_id: input.mutationId,
        },
      },
      select: { payload_hash: true, outcome: true, result: true },
    });
    if (!row) return null;
    if (row.payload_hash !== payloadHash) {
      return {
        outcome: 'rejected',
        code: 'id_reused',
        reason: null,
        warnings: [],
        seq: null,
        isRepeat: true,
      };
    }
    const { code, reason, warnings, seq } = row.result as unknown as Stored;
    return {
      outcome: row.outcome as Reconciled['outcome'],
      code,
      reason,
      warnings,
      seq,
      isRepeat: true,
    };
  }

  /** 予約番号は端末が決める。切れていた別の端末と重なっていたら、店が読み違えないように振り直す */
  private async withFreeCode(
    tx: Tx,
    storeId: string,
    command: LedgerCommand,
  ): Promise<LedgerCommand> {
    const isTaken = async (code: string, id: string) =>
      (await tx.reservations.count({
        where: { store_id: storeId, code, id: { not: id } },
      })) > 0;
    const free = async <T extends { id: string; code: string }>(row: T) => {
      let { code } = row;
      while (await isTaken(code, row.id)) code = newHumanCode(6);
      return code === row.code ? row : { ...row, code };
    };
    switch (command.type) {
      case 'reservation.create':
      case 'walk_in.seat':
        return free(command);
      case 'waitlist.book':
        return { ...command, reservation: await free(command.reservation) };
      case 'waitlist.notify': {
        if (!command.offer) return command;
        const { reservationId: id, code } = command.offer;
        return {
          ...command,
          offer: { ...command.offer, code: (await free({ id, code })).code },
        };
      }
      default:
        return command;
    }
  }

  private async contextOf(
    tx: Tx,
    input: Prepared,
    command: LedgerCommand,
    state: LedgerState,
    batchEvents: LedgerEvent[] | undefined,
  ): Promise<LedgerContext> {
    const { actorKind, actorId, actorName } = toEventActor(input.actor);
    const target = targetReservationId(command);
    return {
      nowMs: input.nowMs,
      occurredMs: input.occurredMs,
      actor: { kind: actorKind, id: actorId, name: actorName },
      channel: input.channel,
      batchId: input.mutationId,
      newId: idsFrom(input.mutationId),
      isReplay: input.isReplay ?? false,
      isStoreOffline:
        (input.channel !== 'staff' || mayAskToMove(command, state)) &&
        (await this.ledger.isStoreOffline(tx, state, input.nowMs)),
      batchEvents,
      history: target
        ? await this.ledger.readHistory(tx, target, {
            // 書くたびに版は 1 つ、履歴は 1 件増える
            changes: behindBy(command, state.reservations[target]?.lockNo),
            sinceMs: input.isReplay ? input.occurredMs : undefined,
          })
        : undefined,
    };
  }

  /**
   * 行を書く。卓の重なりは DB が最後に確かめる。
   *
   * 判定は通ったのに DB で重なるのは、台帳を通らずに書かれた行があるとき。断って、人に見せる
   * （黙って上書きしない）。鍵と «断った» の記録は残したいので、ここだけを巻き戻す。
   */
  private async applyOrRefuse(
    tx: Tx,
    storeId: string,
    patch: readonly PatchOp[],
  ): Promise<LedgerReason | null> {
    const tableIds = patch.flatMap((op) =>
      op.table === 'reservation_tables'
        ? op.rows.map((row) => row.tableId)
        : [],
    );
    await tx.$executeRaw`SAVEPOINT ledger_patch`;
    try {
      if (tableIds.length > 0) {
        // 入れ替えの途中では必ず一度重なる。書き終えた所で確かめる
        await tx.$executeRaw`SET CONSTRAINTS booking.ex_booking_reservation_tables_overlap DEFERRED`;
      }
      await this.ledger.applyPatch(tx, storeId, patch);
      if (tableIds.length > 0) {
        await tx.$executeRaw`SET CONSTRAINTS booking.ex_booking_reservation_tables_overlap IMMEDIATE`;
      }
      return null;
    } catch (error) {
      const state = readDbError(error)?.sqlState;
      if (state !== '23P01' && state !== '23505') throw error;
      await tx.$executeRaw`ROLLBACK TO SAVEPOINT ledger_patch`;
      if (state === '23P01') {
        return {
          code: 'table_occupied',
          details: { tableIds, reservationIds: [], suggestion: null },
          canOverride: false,
        };
      }
      const inserted = patch.find((op) => op.op === 'insert');
      return {
        code: 'already_exists',
        details: { entity: 'reservation', id: inserted?.row.id ?? '' },
        canOverride: false,
      };
    }
  }

  private async finish(
    tx: Tx,
    input: Prepared,
    payloadHash: string,
    result: Pick<LedgerWriteResult, 'outcome' | 'code'> & Partial<Stored>,
  ): Promise<LedgerWriteResult> {
    const stored: Stored = {
      code: result.code,
      reason: result.reason ?? null,
      warnings: result.warnings ?? [],
      seq: result.seq ?? null,
    };
    const { actor, claimedMs } = input;
    // 直したときだけ、端末が言ってきた時刻を残す（時計の狂った端末を見つけるため）
    const recorded =
      claimedMs !== undefined && claimedMs !== input.occurredMs
        ? { ...stored, claimedMs }
        : stored;
    await tx.client_mutations.create({
      data: {
        store_id: input.storeId,
        mutation_id: input.mutationId,
        device_id: deviceIdOf(actor),
        device_seq: input.deviceSeq ?? null,
        actor_staff_id: actor.kind === 'staff' ? actor.staffId : null,
        kind: input.command.type,
        payload_hash: payloadHash,
        outcome: result.outcome,
        result: recorded as unknown as Prisma.InputJsonObject,
        occurred_at: new Date(input.occurredMs),
      },
      select: { mutation_id: true },
    });
    return { ...stored, outcome: result.outcome, isRepeat: false };
  }
}

/** この操作が閉じる・戻す受信箱の項目 */
function inboxTargetsOf(
  command: LedgerCommand,
  batchEvents: readonly LedgerEvent[] = [],
): string[] {
  if (command.type === 'inbox.resolve' || command.type === 'inbox.reopen') {
    return [command.id];
  }
  return batchEvents.flatMap((event) =>
    event.entity === 'inbox' ? [event.entityId] : [],
  );
}

const deviceIdOf = (actor: ActorContext) =>
  'deviceId' in actor ? actor.deviceId : null;

/** 端末がつながらずに操作をためておける長さ（端末の側も、この長さで名前と電話を消す） */
const OLDEST_MS = 72 * 60 * 60_000;
/** 端末の時計が狂っていて «未来»・«何日も前» になった時刻は、受け取った時刻に直す */
const plausibleMs = (occurredMs: number | undefined, nowMs: number): number =>
  occurredMs === undefined ||
  occurredMs > nowMs ||
  occurredMs < nowMs - OLDEST_MS
    ? nowMs
    : occurredMs;

/** 配席の確定後の、席の移動の案を出しうる操作か（#2302）。それ以外のスタッフの操作では、端末の接続を調べない */
const mayAskToMove = (command: LedgerCommand, state: LedgerState): boolean =>
  state.day?.state === 'frozen' &&
  (command.type === 'reservation.create' || command.type === 'waitlist.book');

function behindBy(command: LedgerCommand, lockNo: number | undefined): number {
  const base = 'base' in command ? command.base : undefined;
  return base && lockNo !== undefined ? Math.max(0, lockNo - base.lockNo) : 0;
}

/**
 * 受信箱などの新しい行の ID。操作の鍵から順に作るので、画面が先に見せた行と同じ ID になる
 * （app-business/app/offline/engine.ts と同じ作り方。違うと、同じ知らせが 2 つ並ぶ）。
 */
function idsFrom(mutationId: string): () => string {
  let count = 0;
  return () => {
    count += 1;
    return `${mutationId.slice(0, -4)}${count.toString(16).padStart(4, '0')}`;
  };
}
