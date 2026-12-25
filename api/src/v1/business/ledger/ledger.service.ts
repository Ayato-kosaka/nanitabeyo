import { Injectable } from '@nestjs/common';
import type { MutationCode } from '@shared/contracts/errors';
import type {
  Mutation,
  MutationOutcome,
  MutationsResult,
  UnreadableMutation,
} from '@shared/contracts/ledger';
import {
  hiddenFieldsOf,
  RESERVATION_GUEST_FIELDS,
} from '@shared/domain/guestFields';
import {
  type LedgerCommand,
  permissionFor,
} from '@shared/domain/ledger/commands';
import type { BusinessPermission } from '@shared/domain/permissions';
import {
  type ActorContext,
  BusinessContextService,
  conflict,
  type StoreContext,
  unauthenticated,
} from '../../../core/business';
import { BusinessAccessRepository } from '../../../core/business/access.repository';
import { LedgerWriter } from '../../../core/ledger';
import { AppLoggerService } from '../../../core/logger/logger.service';

/** これより前に押された操作は «切れている間に押された» とみなす。画面の offline/engine.ts と同じ値 */
const REPLAY_AFTER_MS = 30_000;

const refused = (mutationId: string, code: MutationCode): MutationOutcome => ({
  mutationId,
  outcome: 'rejected',
  code,
  reason: null,
  warnings: [],
  seq: null,
});

/** 閲覧できない項目の変更か。登録のときは元の値が無いため、対象にしない */
const changesHidden = (
  command: LedgerCommand,
  permissions: ReadonlySet<BusinessPermission>,
): boolean =>
  command.type === 'reservation.update' &&
  hiddenFieldsOf(RESERVATION_GUEST_FIELDS, permissions).some(
    (field) => field in command.changes,
  );

type Operator = {
  actor: ActorContext;
  permissions: ReadonlySet<BusinessPermission>;
};

/** #2194 端末から届いた操作の列を、送られた順に 1 件ずつ台帳へ入れる */
@Injectable()
export class LedgerService {
  constructor(
    private readonly context: BusinessContextService,
    private readonly access: BusinessAccessRepository,
    private readonly writer: LedgerWriter,
    private readonly logger: AppLoggerService,
  ) {}

  /**
   * 1 件が断られても、後ろは続ける。途中で落ちたら、端末は同じ束をもう一度送る
   * （済んだぶんは 1 回目の結果が返るだけなので、二重には効かない）。
   */
  async submit(
    store: StoreContext,
    mutations: readonly (Mutation | UnreadableMutation)[],
  ): Promise<MutationsResult> {
    if (store.status === 'closed') throw conflict('STORE_CLOSED');
    const results: MutationOutcome[] = [];
    for (const mutation of mutations) {
      results.push(
        'unreadable' in mutation
          ? this.refuseUnreadable(store, mutation)
          : await this.submitOne(store, mutation),
      );
    }
    return { results };
  }

  private async submitOne(
    store: StoreContext,
    mutation: Mutation,
  ): Promise<MutationOutcome> {
    const { mutationId, command } = mutation;
    const isReplay = Date.now() - mutation.occurredMs > REPLAY_AFTER_MS;
    const operator = await this.operatorOf(store, mutation, isReplay);
    const permission = permissionFor(command);
    if (
      !operator.permissions.has(permission) &&
      !(await this.isApproved(store, permission))
    ) {
      // 記録に残さない。権限が戻ってから送り直せば通る
      return refused(mutationId, 'forbidden');
    }
    if (changesHidden(command, operator.permissions)) {
      return refused(mutationId, 'forbidden');
    }
    const { isRepeat: _isRepeat, ...result } = await this.writer.write({
      storeId: store.storeId,
      mutationId,
      serviceDate: mutation.serviceDate,
      command,
      channel: 'staff',
      actor: operator.actor,
      occurredMs: mutation.occurredMs,
      deviceSeq: mutation.deviceSeq,
      isReplay,
    });
    return { mutationId, ...result };
  }

  /** 控えには残さない。画面を新しくしてから同じ鍵で送り直せば通る */
  private refuseUnreadable(
    { storeId }: StoreContext,
    { mutationId, unreadable, paths }: UnreadableMutation,
  ): MutationOutcome {
    this.logger.warn('LedgerMutationUnreadable', 'submit', {
      storeId,
      mutationId,
      unreadable,
      paths,
    });
    return refused(mutationId, unreadable);
  }

  /**
   * 誰の操作として、何の権限で入れるか。端末の申告（mutation.actor）は、そのままでは信じない。
   *
   * 共用端末では、押した人と、つながって送る時に PIN を入れている人が違うことがある。
   * 後から届いた操作は «その時刻に、その端末で PIN を通していた人» の操作として入れる。
   * 切れている間に交代した人はサーバーから確かめられないので、端末の名前に申告の名前を添えて残し、
   * スタッフの権限までに留める（店長の操作は、つながってから店長が押し直す）。
   */
  private async operatorOf(
    store: StoreContext,
    mutation: Mutation,
    isReplay: boolean,
  ): Promise<Operator> {
    const current: Operator = {
      actor: this.context.currentActor(),
      permissions: store.permissions,
    };
    const { actor } = current;
    if (actor.kind !== 'staff' && actor.kind !== 'device') return current;
    const claimedId = mutation.actor.id;
    const isSamePerson = actor.kind === 'staff' && actor.staffId === claimedId;
    if (isReplay && claimedId && !isSamePerson) {
      const past = await this.access.findPastOperator(
        actor.deviceId,
        claimedId,
        new Date(mutation.occurredMs),
      );
      if (past) return past;
    }
    const permission = permissionFor(mutation.command);
    if (this.context.deviceAccess(permission) === 'ask_operator') {
      throw unauthenticated('STAFF_PIN_REQUIRED');
    }
    return current;
  }
  /** 共用端末で、店長が «この 1 回だけ» と許した操作か */
  private async isApproved(
    { storeId }: StoreContext,
    permission: BusinessPermission,
  ): Promise<boolean> {
    const claim = this.context.stepUpClaim();
    if (!claim || this.context.deviceAccess(permission) !== 'ask_manager') {
      return false;
    }
    // 同じ操作は鍵（mutationId）で 1 回しか効かないので、送り直しでは同じ許しを使える
    const approval = await this.access.redeemApproval({
      storeId,
      permission,
      claim,
      isRepeatable: true,
    });
    return approval !== null;
  }
}
