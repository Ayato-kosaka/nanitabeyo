import { randomUUID } from 'node:crypto';
import { Injectable } from '@nestjs/common';
import type { AlertRecipient } from '@shared/contracts/alerts';
import { type AlertEvent, unreachableAlerts } from '@shared/domain/alerts';
import {
  type ActorContext,
  AuditService,
  BusinessTransaction,
  notFound,
  type StoreContext,
  type Tx,
  unprocessable,
} from '../../../core/business';
import {
  hashVerificationCode,
  isSameText,
  verificationCodeOf,
} from '../../../core/business/secrets';
import { MessageSender, sendForScreen } from '../messaging/message-sender';
import { profileUserId } from '../stores/store-actor';

const CODE_MINUTES = 30;
/** 1 店舗の宛先の上限。まとめて登録して、当社から知らない人へ大量に送らせないため */
const MAX_RECIPIENTS = 20;

const MAX_ATTEMPTS = 5;
const REISSUE_MS = 60_000;
/** 送り直すたびに別の番号にする。同じ番号のままだと、送り直すだけで何度でも試せる */
const codeOf = (id: string, issuedAt: Date) =>
  verificationCodeOf(`${id}:${issuedAt.getTime()}`);
/** 「試した回数:番号のハッシュ」。回数の列が無いので、同じ列に入れて 1 文で数える */
const sealCode = (id: string, issuedAt: Date) =>
  `0:${hashVerificationCode(id, codeOf(id, issuedAt))}`;

/**
 * 続けて 2 回送信されたら、同じ番号のままにする（先に届いたメールの番号が使えなくならないように）。
 * 試した回数もそのまま残し、使い切っていれば新しい番号にする
 */
const usableIssue = (row: {
  verify_token_hash: string | null;
  created_at: Date;
}): Date | null =>
  row.verify_token_hash !== null &&
  Number(row.verify_token_hash.split(':')[0]) < MAX_ATTEMPTS &&
  Date.now() - row.created_at.getTime() < REISSUE_MS
    ? row.created_at
    : null;

export type AddedRecipient = {
  id: string;
  email: string;
  isVerified: boolean;
  isMine: boolean;
  /** お試しのときだけ。画面に番号を出して先へ進める */
  mockCode: string | null;
};

/**
 * #2194 店舗の通知の宛先。初期設定（はじめての設定）と通知の設定の両方が使う。
 *
 * 【設計】予約の内容が届くので、打ち間違えた他人のアドレスへは送らない。
 * 本人のログイン用のメール以外は、6 桁の番号で確認できるまで送信の対象にしない。
 */
@Injectable()
export class AlertRecipientsService {
  constructor(
    private readonly transaction: BusinessTransaction,
    private readonly sender: MessageSender,
    private readonly audit: AuditService,
  ) {}

  async list(tx: Tx, store: StoreContext): Promise<AlertRecipient[]> {
    const rows = await tx.alert_recipients.findMany({
      where: {
        organization_id: store.organizationId,
        OR: [{ store_id: store.storeId }, { store_id: null }],
        AND: [{ OR: [{ stop_reason: null }, { stop_reason: 'bounced' }] }],
      },
      orderBy: [{ created_at: 'asc' }, { id: 'asc' }],
      include: { members: { select: { email: true, display_name: true } } },
    });
    return rows.map((row) => ({
      id: row.id,
      email: row.members?.email ?? row.email ?? '',
      memberName: row.members?.display_name ?? null,
      events: row.events as AlertEvent[],
      isVerified: row.verified_at !== null,
      isStopped: row.stopped_at !== null,
      isCompanyWide: row.store_id === null,
    }));
  }

  /** ログインに使っているメールは、もう本人に届くと分かっている。別のアドレスは番号で確認する */
  async add(
    store: StoreContext,
    actor: ActorContext,
    email: string,
    events?: readonly AlertEvent[],
  ): Promise<AddedRecipient> {
    const added = await this.transaction.run(async (tx) => {
      const member = await this.memberOf(tx, actor);
      const isMine =
        !!member?.email && member.email.toLowerCase() === email.toLowerCase();
      const owner = isMine ? { member_id: member.id } : { email };
      const scope = {
        organization_id: store.organizationId,
        store_id: store.storeId,
      };
      // 2 回続けて送られても、同じ宛先が 1 件になるように順番に並べる
      await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtextextended('alert-contacts:' || ${store.storeId}, 0))`;
      const existing = await tx.alert_recipients.findFirst({
        where: { ...scope, ...owner },
        select: {
          id: true,
          verified_at: true,
          verify_token_hash: true,
          created_at: true,
        },
      });
      if (!existing) {
        const count = await tx.alert_recipients.count({
          where: { ...scope, stopped_at: null },
        });
        if (count >= MAX_RECIPIENTS) throw unprocessable('TOO_MANY_ROWS');
      }
      const id = existing?.id ?? randomUUID();
      const issued = existing && usableIssue(existing);
      const issuedAt = issued ?? new Date();
      const isVerified = isMine || existing?.verified_at != null;
      const data = {
        stopped_at: null,
        stop_reason: null,
        ...(events ? { events: [...events] } : {}),
        ...(isVerified
          ? { verified_at: existing?.verified_at ?? new Date() }
          : issued
            ? {}
            : {
                verify_token_hash: sealCode(id, issuedAt),
                // 番号の期限はこの時刻から数える
                created_at: issuedAt,
              }),
      };
      await tx.alert_recipients.upsert({
        where: { id },
        create: {
          id,
          ...scope,
          ...owner,
          ...data,
          created_by: profileUserId(actor),
        },
        update: data,
        select: { id: true },
      });
      await this.record(tx, store, 'store.alert_contact_added', id);
      return { id, email, isVerified, isMine, issuedAt };
    });
    const { issuedAt, ...result } = added;
    const mockCode = added.isVerified
      ? null
      : await this.sendCode(store, codeOf(added.id, issuedAt), email);
    return { ...result, mockCode };
  }

  /** 番号を送る。実際には送信しない宛先のときは、画面に表示するための番号を返す */
  private async sendCode(
    store: StoreContext,
    code: string,
    email: string,
  ): Promise<string | null> {
    await sendForScreen(this.sender, {
      id: randomUUID(),
      storeId: store.storeId,
      channel: 'email',
      to: email,
      fromName: 'なに食べよ',
      replyTo: null,
      subject: '通知の宛先の確認',
      body: [
        '店舗の通知の宛先として、このメールアドレスが登録されました。',
        `確認用コード: ${code}`,
        `${CODE_MINUTES}分以内に、設定の画面で入力してください。`,
        'お心当たりがない場合は、このメールを破棄してください。通知は送信されません。',
      ].join('\n\n'),
      isDemo: store.isDemo,
    });
    return this.sender.isPracticeTo(email, store.isDemo) ? code : null;
  }

  async confirm(store: StoreContext, id: string, code: string): Promise<void> {
    // 数えるのを先に確定させる。照合と同じトランザクションにすると、同時に何通りでも試せる
    const [counted] = await this.transaction.db.$queryRaw<{ sealed: string }[]>`
      UPDATE business.alert_recipients AS a
      SET verify_token_hash = (split_part(a.verify_token_hash, ':', 1)::int + 1) || ':' || split_part(a.verify_token_hash, ':', 2)
      WHERE a.id = ${id}::uuid AND a.store_id = ${store.storeId}::uuid AND a.verified_at IS NULL
        AND a.verify_token_hash IS NOT NULL AND split_part(a.verify_token_hash, ':', 1)::int < ${MAX_ATTEMPTS}
        AND a.created_at > ${new Date(Date.now() - CODE_MINUTES * 60_000)}
      RETURNING a.verify_token_hash AS sealed`;
    if (!counted) throw unprocessable('VERIFICATION_CODE_EXPIRED');
    const [attempts, hash] = counted.sealed.split(':');
    if (!isSameText(hash, hashVerificationCode(id, code))) {
      throw unprocessable('VERIFICATION_CODE_WRONG', undefined, {
        attemptsLeft: MAX_ATTEMPTS - Number(attempts),
      });
    }
    await this.transaction.run(async (tx) => {
      const { count } = await tx.alert_recipients.updateMany({
        where: { id, verify_token_hash: counted.sealed },
        data: { verified_at: new Date(), verify_token_hash: null },
      });
      if (count === 0) throw unprocessable('VERIFICATION_CODE_EXPIRED');
      await this.record(tx, store, 'store.alert_contact_verified', id);
    });
  }

  async setEvents(
    store: StoreContext,
    id: string,
    events: readonly AlertEvent[],
  ): Promise<void> {
    await this.change(store, async (tx) => {
      const { count } = await tx.alert_recipients.updateMany({
        where: { id, store_id: store.storeId, stopped_at: null },
        data: { events: [...events] },
      });
      if (count === 0) throw notFound('ALERT_RECIPIENT_NOT_FOUND');
      await this.record(tx, store, 'store.alert_contact_changed', id);
    });
  }

  /** 使い始める前（初期設定）は、最後の 1 件も外せる。使い始めたら、必ず 1 件は残す */
  async remove(
    store: StoreContext,
    id: string,
    isKeepingOne: boolean,
  ): Promise<void> {
    const work = async (tx: Tx) => {
      const { count } = await tx.alert_recipients.updateMany({
        where: { id, store_id: store.storeId, stopped_at: null },
        data: { stopped_at: new Date(), stop_reason: 'removed' },
      });
      if (count === 0) return;
      await this.record(tx, store, 'store.alert_contact_removed', id);
    };
    await (isKeepingOne
      ? this.change(store, work)
      : this.transaction.run(work));
  }

  /**
   * 「必ず送る通知」がどこにも届かなくなる変更を断る。
   * もともと宛先が無い店舗で、別の項目の変更まで止めないよう、増えたときだけ見る。
   */
  private async change(
    store: StoreContext,
    work: (tx: Tx) => Promise<void>,
  ): Promise<void> {
    await this.transaction.run(async (tx) => {
      await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtextextended('alert-contacts:' || ${store.storeId}, 0))`;
      const before = await this.unreachable(tx, store);
      await work(tx);
      const after = await this.unreachable(tx, store);
      if (after.length > before.length) {
        throw unprocessable('ALERT_UNREACHABLE', undefined, { events: after });
      }
    });
  }

  async unreachable(tx: Tx, store: StoreContext): Promise<AlertEvent[]> {
    const recipients = await this.list(tx, store);
    return unreachableAlerts(recipients.filter((row) => !row.isStopped));
  }

  private async memberOf(tx: Tx, actor: ActorContext) {
    if (actor.kind !== 'member') return null;
    return tx.members.findUnique({
      where: { id: actor.memberId },
      select: { id: true, email: true },
    });
  }

  private record(
    tx: Tx,
    store: StoreContext,
    action: string,
    targetId: string,
  ): Promise<void> {
    return this.audit.record(tx, {
      organizationId: store.organizationId,
      storeId: store.storeId,
      action,
      targetType: 'alert_recipient',
      targetId,
    });
  }
}
