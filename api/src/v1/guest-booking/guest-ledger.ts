import { randomUUID } from 'node:crypto';
import { Injectable } from '@nestjs/common';
import { guestReasonOf } from '@shared/contracts/errors';
import type { LedgerCommand } from '@shared/domain/ledger/commands';
import { reconcileAll } from '@shared/domain/ledger/merge';
import type { LedgerReasonCode } from '@shared/domain/ledger/reasons';
import { type Tx, conflict } from '../../core/business';
import { BusinessException } from '../../core/business/business-error';
import {
  LedgerClock,
  LedgerWriter,
  type LedgerWriteResult,
} from '../../core/ledger';
import type { GuestCaller } from './guest-caller';
import type { GuestStore } from './guest-stores';

/** 台帳が断った。客に見せる理由（code）と、店の記録に残す細かい理由を分けて持つ */
export class GuestRefusal extends BusinessException {
  constructor(
    readonly reason: LedgerReasonCode,
    details?: Record<string, unknown>,
  ) {
    super(409, guestReasonOf(reason), 'refused', details);
  }
}

/** 店の外で起きたことが、もう終わった予約に届いた。台帳は受信箱に残すだけで、変えていない */
const NOT_APPLIED: ReadonlySet<string> = new Set([
  'changed_after_end',
  'cancel_after_arrival',
  'cancel_after_no_show',
  'confirm_after_cancel',
  'arrived_after_cancel',
]);

/** #2194 客の側から台帳へ書く、ただ 1 つの通り道。期限の過ぎた仮押さえを片付けてから書く */
@Injectable()
export class GuestLedger {
  constructor(
    private readonly writer: LedgerWriter,
    private readonly clock: LedgerClock,
  ) {}

  async write(input: {
    store: Pick<GuestStore, 'storeId'>;
    serviceDate: string;
    command: LedgerCommand;
    /** `command` の前に当てる操作。1 回の書き込みで両方を当て、片方だけが残ることは無い */
    first?: LedgerCommand;
    caller: Pick<GuestCaller, 'channel' | 'actor'>;
    /** 作るときだけ渡す。省くと毎回新しい操作になる（台帳の側が «もう済んでいる» を見分ける） */
    mutationId?: string;
    /** 席を取りに行く操作。期限の過ぎた仮押さえを先に片付ける */
    takesSeat?: boolean;
    alongside?: (tx: Tx) => Promise<void>;
    /** 台帳に変更が無くても `alongside` を行う（連絡先は同じまま、クーポンや同意だけを選び直したとき） */
    isAlongsideAlways?: boolean;
  }): Promise<LedgerWriteResult> {
    const { storeId } = input.store;
    if (input.takesSeat) {
      await this.clock.releaseHolds(storeId, input.serviceDate);
    }
    const { command, first } = input;
    const commands = first ? [first, command] : [command];
    const result = await this.writer.write({
      storeId,
      mutationId: input.mutationId ?? randomUUID(),
      serviceDate: input.serviceDate,
      command,
      judge:
        first || input.isAlongsideAlways
          ? (_tx, state, ctx) => {
              const result = reconcileAll(state, commands, ctx);
              // 押さえが切れた直後。連絡先もクーポンも書かずに、選び直してもらう
              if (NOT_APPLIED.has(result.code)) {
                throw new GuestRefusal('invalid_transition');
              }
              return Promise.resolve(result);
            }
          : undefined,
      channel: input.caller.channel,
      actor: input.caller.actor,
      alongside: input.alongside,
    });
    if (result.code === 'id_reused' || result.code === 'already_exists') {
      throw conflict('IDEMPOTENCY_KEY_REUSED');
    }
    if (result.reason) throw new GuestRefusal(result.reason.code);
    if (NOT_APPLIED.has(result.code)) {
      throw new GuestRefusal('invalid_transition');
    }
    return result;
  }
}
