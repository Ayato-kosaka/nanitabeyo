import { randomUUID } from 'node:crypto';
import { Injectable, type OnModuleInit } from '@nestjs/common';
import { findSameGuest } from '@shared/domain/guest';
import type { LedgerCommand } from '@shared/domain/ledger/commands';
import { reconcile } from '@shared/domain/ledger/merge';
import { GUEST_LINK_JOB, type Reservation } from '@shared/domain/ledger/types';
import { cutText } from '@shared/domain/storableText';
import type { guests, reservations } from '../../../../../shared/prisma/client';
import { BusinessTransaction, type Tx } from '../../../core/business';
import { uuidFrom } from '../../../core/business/content-hash';
import {
  LedgerRepository,
  LedgerWriter,
  type LedgerWritten,
  type OutboxEntry,
  OutboxRegistry,
} from '../../../core/ledger';
import { AppLoggerService } from '../../../core/logger/logger.service';
import { erasedGuest } from './guest-eraser.service';
import {
  type ContactColumn,
  isLeftover,
  readContactsOnlyFrom,
  readCorrected,
  readHeardOnlyIn,
  readLeft,
} from './guest-origin';
import { firstOf, type GuestGroup, groupIds, groupRows } from './guest-view';
import { GuestsRepository } from './guests.repository';

const LINK = 'guest.link';
const RECOUNT = 'guest.recount';
/** この項目が変わったら、結び付けと数え直しをやり直す */
const WATCHED = [
  'status',
  'startMs',
  'billAmount',
  'guestId',
  'guestName',
  'guestPhoneE164',
  'guestEmail',
  'allergies',
] as const satisfies readonly (keyof Reservation)[];

/** 1 回の定期に使う時間 */
const PRACTICE_BUDGET_MS = 2 * 60_000;
/** 読んでから書くまでに店が触った、を何回までやり直すか。残りは送信待ちの列がやり直す */
const MAX_TRIES = 3;
/** 読んでから書くまでに、予約か、同じ連絡先の顧客が変わった。送信の記録には名前だけが残る */
class Changed extends Error {
  override readonly name = 'GuestLinkChanged';
}

/**
 * #2194 予約と顧客を結び付け、来店の回数を数える。
 *
 * 【設計】どの入口（店・客のページ・電話・サイト）から入った予約も、台帳の変更から同じように結び付ける。
 * 入口ごとに «顧客を探す» を書くと、書き忘れた入口の客だけがいつまでも初めての客になる。
 * 結び付けに失敗しても予約は受けられるように、予約を受けるトランザクションの外でやる。
 *
 * #2364 その間に、店が別の顧客を選んで保存することがある。店の選択が勝つように、店の行のロックの中で
 * «読んだときの予約のまま» を確かめてから書く。顧客の登録と、アレルギー・同意の書き足しも同じ
 * トランザクションで行い、書かないときは何も残さない。
 *
 * #2393 結び付けた後に予約の連絡先が訂正されたら結び付け直し、予約が離れた顧客からは、その予約だけから
 * 加えたものを外す。どちらも記録で確かめられたときだけとする（guest-origin.ts）。
 */
@Injectable()
export class GuestLinkerService implements OnModuleInit {
  constructor(
    private readonly transaction: BusinessTransaction,
    private readonly guests: GuestsRepository,
    private readonly ledger: LedgerRepository,
    private readonly writer: LedgerWriter,
    private readonly outbox: OutboxRegistry,
    private readonly logger: AppLoggerService,
  ) {}

  onModuleInit(): void {
    this.outbox.plan(planGuestSync);
    this.outbox.handle(LINK, ({ payload }) =>
      this.link(String(payload.reservationId)),
    );
    this.outbox.handle(RECOUNT, ({ payload }) =>
      this.recount(String(payload.guestId)),
    );
  }

  async link(reservationId: string): Promise<void> {
    for (let tries = 1; ; tries += 1) {
      try {
        return await this.linkOnce(reservationId);
      } catch (error) {
        if (!(error instanceof Changed) || tries === MAX_TRIES) throw error;
      }
    }
  }

  private async linkOnce(reservationId: string): Promise<void> {
    const { db } = this.transaction;
    const row = await db.reservations.findUnique({
      where: { id: reservationId },
    });
    if (!row || row.status === 'hold') return;
    const { organization_id: organizationId } =
      await db.stores.findUniqueOrThrow({
        where: { id: row.store_id },
        select: { organization_id: true },
      });
    // 情報を消した顧客を指す予約は、決まっていないものとして扱う
    const known = row.guest_id
      ? await this.guests.findGroup(db, organizationId, row.guest_id)
      : null;
    const guestId =
      known && !(await this.isMoved(row, known))
        ? await this.keep(organizationId, row)
        : await this.choose(organizationId, row, known);
    if (guestId) await this.recount(guestId);
    for (const leftId of await readLeft(db, row.id)) {
      await this.leave(organizationId, row, leftId);
    }
  }

  /** 顧客の決まっている予約。予約で聞いたことを、その顧客に足す */
  private async keep(
    organizationId: string,
    row: reservations,
  ): Promise<string> {
    const guestId = row.guest_id!;
    await this.transaction.run(async (tx) => {
      await this.ledger.lockStore(tx, row.store_id);
      const now = await tx.reservations.findUnique({
        where: { id: row.id },
        select: { lock_no: true },
      });
      if (now?.lock_no !== row.lock_no) throw new Changed();
      await this.addTo(tx, organizationId, guestId, row);
      await this.correct(tx, organizationId, guestId, row);
    });
    return guestId;
  }

  /**
   * #2405 この予約から加えた連絡先を、予約の訂正に合わせる。訂正の前の番号が残ると、誤った宛先へ連絡してしまう。
   * 店舗が登録・編集した連絡先と、ほかの予約にもある連絡先は変えない（guest-origin.ts）
   */
  private async correct(
    tx: Tx,
    organizationId: string,
    guestId: string,
    row: reservations,
  ): Promise<void> {
    const group = await this.guests.findGroup(tx, organizationId, guestId);
    if (!group) throw new Changed();
    const contact = contactOf(row);
    // 統合した顧客の連絡先も、残した顧客の画面に表示する
    for (const guest of groupRows(group)) {
      const isStale = (column: ContactColumn) =>
        guest[column] !== null &&
        guest[column]?.toLowerCase() !== contact[column]?.toLowerCase();
      if (!isStale('phone_e164') && !isStale('email')) continue;
      const own = await readContactsOnlyFrom(
        tx,
        row.id,
        guest,
        groupIds(group),
        true,
      );
      await this.edit(
        tx,
        guest,
        Object.fromEntries(
          own.filter(isStale).map((column) => [column, contact[column]]),
        ),
      );
    }
  }

  private async edit(
    tx: Tx,
    { id }: guests,
    data: Partial<Pick<guests, ContactColumn | 'allergies'>>,
  ): Promise<void> {
    if (Object.keys(data).length === 0) return;
    await tx.guests.update({
      where: { id },
      data: { ...data, updated_at: new Date(), lock_no: { increment: 1 } },
      select: { id: true },
    });
  }

  /** 自動で結び付けた後に訂正した連絡先が、結び付いている顧客のものと違うか */
  private async isMoved(row: reservations, group: GuestGroup) {
    const corrected = await readCorrected(this.transaction.db, row.id);
    return corrected.some((field) => {
      const column = field === 'guestEmail' ? 'email' : 'phone_e164';
      const value = contactOf(row)[column];
      const known = groupRows(group).flatMap((guest) => guest[column] ?? []);
      return (
        value !== null &&
        known.length > 0 &&
        !known.some((own) => own.toLowerCase() === value.toLowerCase())
      );
    });
  }

  /**
   * 顧客の決まっていない予約に、同じ連絡先の顧客を結び付ける。いなければ登録する。
   * @param left 連絡先を訂正する前に結び付いていた顧客
   */
  private async choose(
    organizationId: string,
    row: reservations,
    left: GuestGroup | null,
  ): Promise<string | null> {
    // 誤登録にした予約には書けない。断られた記録が残ると、元に戻した後も結び付かない
    if (row.status === 'deleted') return left && row.guest_id;
    const { db } = this.transaction;
    // この予約から自動で登録しただけの顧客は、訂正前の番号を持ったままなので、行き先に数えない
    const exceptId =
      left && (await isLeftover(db, left.root, row.id)) ? left.root.id : null;
    const found = await this.findSame(db, organizationId, row, exceptId);
    const name = row.guest_name?.trim();
    const key = keyOf(row);
    if (left && (!key || (!found && !name) || found === left.root.id)) {
      return this.keep(organizationId, row);
    }
    if (!key || (!found && !name)) return null;
    const guestId = found ?? randomUUID();
    const command: LedgerCommand = {
      type: 'reservation.update',
      id: row.id,
      changes: { guestId },
    };
    await this.writer.write({
      storeId: row.store_id,
      // 練習用の店は、毎朝同じ ID で予約を作り直す。作った時刻を入れないと «処理済み» と扱われる
      mutationId: uuidFrom(
        'guest_link',
        row.id,
        guestId,
        String(row.created_at.getTime()),
        // 訂正を取り消して前の顧客へ戻すときに、前に結び付けた操作の送り直しと扱われないようにする
        String(row.lock_no),
      ),
      serviceDate: row.service_date.toISOString().slice(0, 10),
      command,
      channel: 'staff',
      actor: { kind: 'system', job: GUEST_LINK_JOB },
      judge: async (tx, state, ctx) => {
        if (state.reservations[row.id]?.lockNo !== row.lock_no) {
          throw new Changed();
        }
        const result = reconcile(state, command, ctx);
        if (!result.decision.ok) return result;
        // 同じ客の予約が同時に 2 件入っても、顧客を 2 人作らない
        await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtextextended(${`guest:${organizationId}:${key}`}, 0))`;
        const same = await this.findSame(tx, organizationId, row, exceptId);
        if (same !== found) throw new Changed();
        if (!found) {
          await tx.guests.create({
            data: {
              id: guestId,
              organization_id: organizationId,
              name: cutText(name!, 100),
              phone_e164: row.guest_phone_e164,
              email: row.guest_email,
              allergies: row.allergies,
              // 自動で登録した顧客かを、結び付けの履歴の時刻と比べて見分ける（isLeftover）
              created_at: new Date(),
            },
            select: { id: true },
          });
        }
        await this.addTo(tx, organizationId, guestId, row);
        return result;
      },
    });
    return guestId;
  }

  /**
   * #2393 予約が離れた顧客を片付ける。この予約から自動で登録しただけの顧客は一覧から外し、ほかの顧客からは
   * この予約だけから加えたアレルギーと連絡先を外す。お知らせの同意は、同意した連絡先の顧客に残す。
   *
   * 【設計】行は消さずに、本人の求めで情報を消したときと同じ形にする。元に戻す操作と、切れていた端末の保存が、
   * 後からこの顧客を指すことがある（無い顧客を指す保存は失敗する）。指された予約は `choose` が結び付け直す。
   */
  private async leave(
    organizationId: string,
    row: reservations,
    leftId: string,
  ): Promise<void> {
    await this.transaction.run(async (tx) => {
      await this.ledger.lockStore(tx, row.store_id);
      const read = () => this.guests.findGroup(tx, organizationId, leftId);
      const seen = await read();
      if (!seen) return;
      await this.guests.lock(tx, organizationId, groupIds(seen));
      const group = await read();
      if (group?.root.id !== seen.root.id) throw new Changed();
      const ids = groupIds(group);
      const now = await tx.reservations.findUnique({
        where: { id: row.id },
        select: { guest_id: true },
      });
      // 待っている間に戻した、または 2 人をまとめた
      if (!now || (now.guest_id && ids.includes(now.guest_id))) return;
      const { root } = group;
      if (await isLeftover(tx, root, row.id)) {
        await tx.guests.updateMany({
          where: { id: root.id },
          data: erasedGuest(),
        });
        return;
      }
      const hasConsent = await tx.guest_consents.count({
        where: {
          guest_id: { in: ids },
          reservation_id: row.id,
          kind: 'marketing',
        },
      });
      // 統合した顧客のアレルギーと連絡先も、残した顧客の画面に表示する
      for (const guest of groupRows(group)) {
        const heard = await readHeardOnlyIn(tx, row.id, guest, ids);
        const contacts =
          hasConsent > 0
            ? []
            : await readContactsOnlyFrom(tx, row.id, guest, ids, false);
        await this.edit(tx, guest, {
          ...(heard.length > 0
            ? { allergies: guest.allergies.filter((a) => !heard.includes(a)) }
            : {}),
          ...Object.fromEntries(contacts.map((column) => [column, null])),
        });
      }
    });
  }

  /**
   * 練習用の店の予約に顧客を結び付ける。1 時間ごとの定期から呼び、残りは次の回に続ける。
   *
   * 【設計】練習用の店の予約は台帳の変更としてではなくまとめて書かれるため、planGuestSync が動かない。
   */
  async linkPractice(): Promise<{ linked: number; failed: number }> {
    const until = Date.now() + PRACTICE_BUDGET_MS;
    const rows = await this.transaction.db.$queryRaw<{ id: string }[]>`
      SELECT r.id FROM booking.reservations r JOIN business.stores s ON s.id = r.store_id
      WHERE s.is_demo AND s.status = 'active' AND r.guest_id IS NULL AND r.status NOT IN ('hold', 'deleted')
        AND r.guest_name IS NOT NULL AND (r.guest_phone_e164 IS NOT NULL OR r.guest_email IS NOT NULL)
      ORDER BY r.start_at, r.id LIMIT 1000`;
    const result = { linked: 0, failed: 0 };
    for (const { id } of rows) {
      if (Date.now() > until) break;
      try {
        await this.link(id);
        result.linked += 1;
      } catch (error) {
        result.failed += 1;
        this.logger.warn('PracticeGuestLinkFailed', 'linkPractice', {
          reservationId: id,
          name: (error as Error).name,
        });
      }
    }
    return result;
  }

  private async recount(guestId: string): Promise<void> {
    await this.transaction.run(async (tx) => {
      const guest = await tx.guests.findUnique({
        where: { id: guestId },
        select: { id: true, merged_into_id: true, organization_id: true },
      });
      if (!guest) return;
      const rootId = guest.merged_into_id ?? guest.id;
      await this.guests.lock(tx, guest.organization_id, [rootId]);
      await this.guests.recount(tx, rootId);
    });
  }

  /** この予約の客。連絡先の無い予約からは探さない（同姓の別人と混ざり、二度と見分けられなくなる） */
  private async findSame(
    tx: Tx,
    organizationId: string,
    row: reservations,
    exceptId: string | null,
  ): Promise<string | null> {
    const candidates = await this.guests.findByContact(
      tx,
      organizationId,
      { phoneE164: row.guest_phone_e164, email: row.guest_email },
      exceptId,
    );
    const same = findSameGuest(
      candidates.flatMap((group) =>
        groupRows(group).map((guest) => ({
          id: group.root.id,
          name: guest.name,
          nameKana: guest.name_kana,
        })),
      ),
      row.guest_name,
    );
    return same?.id ?? null;
  }

  /** 予約で聞いたことと、予約のときの同意を顧客に足す */
  private async addTo(
    tx: Tx,
    organizationId: string,
    guestId: string,
    row: reservations,
  ): Promise<void> {
    const read = () => this.guests.findGroup(tx, organizationId, guestId);
    const seen = await read();
    // 読んだ後に、情報を消した顧客・一覧から外した顧客
    if (!seen) throw new Changed();
    // 店が同時に直した連絡先を、予約の値で上書きしない
    await this.guests.lock(tx, organizationId, groupIds(seen));
    const group = await read();
    // 待っている間に、まとめた・分けた・消した
    if (group?.root.id !== seen.root.id) throw new Changed();
    await this.fill(tx, group, row);
    const { count } = await tx.guest_consents.updateMany({
      where: { reservation_id: row.id, guest_id: null },
      data: { guest_id: guestId },
    });
    if (count > 0) {
      await this.guests.syncMarketing(tx, seen.root.id);
    }
  }

  /** アレルギーは増やすだけ（今回書かなかった ≠ 治った）。連絡先は空欄だけ埋める */
  private async fill(tx: Tx, group: GuestGroup, row: reservations) {
    const { root } = group;
    const known = new Set(groupRows(group).flatMap((guest) => guest.allergies));
    const added = row.allergies.filter((item) => !known.has(item));
    const phone = firstOf(group, 'phone_e164') ? null : row.guest_phone_e164;
    const email = firstOf(group, 'email') ? null : row.guest_email;
    if (added.length === 0 && !phone && !email) return;
    await tx.guests.update({
      where: { id: root.id },
      data: {
        ...(added.length > 0 ? { allergies: { push: added } } : {}),
        ...(phone ? { phone_e164: phone } : {}),
        ...(email ? { email } : {}),
        updated_at: new Date(),
        lock_no: { increment: 1 },
      },
      select: { id: true },
    });
  }
}

const contactOf = (row: reservations) => ({
  phone_e164: row.guest_phone_e164,
  email: row.guest_email,
});
const keyOf = (row: reservations) =>
  row.guest_phone_e164 ?? row.guest_email?.toLowerCase() ?? null;

function planGuestSync(written: LedgerWritten): OutboxEntry[] {
  const { before, after, patch, actor } = written;
  const isLink = actor.kind === 'system' && actor.job === GUEST_LINK_JOB;
  const ids = new Set(
    patch.flatMap((op) => {
      if (op.table !== 'reservations') return [];
      return [op.op === 'insert' ? op.row.id : op.id];
    }),
  );
  return [...ids].flatMap((id): OutboxEntry[] => {
    const [was, now] = [before.reservations[id], after.reservations[id]];
    const isChanged = WATCHED.some((field) => was?.[field] !== now?.[field]);
    if (!isChanged || !now || now.status === 'hold') return [];
    // 自動で結び付けた変更では、もう一度結び付けに来ない。店が顧客を替えたときは、選んだ顧客にも
    // アレルギーなどを足す（#2364 替えた時刻によって、足すかどうかが変わらないようにする）
    const entries: OutboxEntry[] =
      isLink && now.guestId
        ? [recountOf(now.guestId)]
        : [{ topic: LINK, payload: { reservationId: id }, coalesceKey: id }];
    // 別の人に付け替えたら、前の人の回数も減らす
    if (was?.guestId && was.guestId !== now.guestId) {
      entries.push(recountOf(was.guestId));
    }
    return entries;
  });
}
const recountOf = (guestId: string): OutboxEntry => ({
  topic: RECOUNT,
  payload: { guestId },
  coalesceKey: guestId,
});
