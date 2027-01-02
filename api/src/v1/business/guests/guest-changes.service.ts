import { Injectable } from '@nestjs/common';
import type {
  BlockGuestInput,
  CreateGuestInput,
  MarketingConsentInput,
  UpdateGuestInput,
} from '@shared/contracts/guests';
import {
  GUEST_PROFILE_FIELDS,
  hiddenFieldsOf,
} from '@shared/domain/guestFields';
import type { Prisma } from '../../../../../shared/prisma/client';
import {
  AuditService,
  BusinessTransaction,
  conflict,
  forbidden,
  notFound,
  type StoreContext,
  type Tx,
} from '../../../core/business';
import { CONTACTS, FILLED } from './guest-origin';
import { firstOf, type GuestGroup, groupIds, groupRows } from './guest-view';
import { GuestsRepository } from './guests.repository';

/** 画面の項目 → 列 */
const COLUMN_OF = {
  name: 'name',
  nameKana: 'name_kana',
  company: 'company',
  phoneE164: 'phone_e164',
  email: 'email',
  birthday: 'birthday',
  allergies: 'allergies',
  preferences: 'preferences',
  note: 'note',
  tags: 'tags',
  isVip: 'is_vip',
} as const;
type Field = keyof typeof COLUMN_OF;
type Changes = Omit<UpdateGuestInput, 'lockNo'>;
const fieldsOf = (input: Changes) =>
  (Object.keys(input) as Field[]).filter((field) => input[field] !== undefined);

/** #2194 顧客を足す・直す・まとめる・分ける・受付を停止する */
@Injectable()
export class GuestChangesService {
  constructor(
    private readonly transaction: BusinessTransaction,
    private readonly guests: GuestsRepository,
    private readonly audit: AuditService,
  ) {}

  async create(store: StoreContext, input: CreateGuestInput): Promise<void> {
    await this.transaction.run(async (tx) => {
      const { count } = await tx.guests.createMany({
        data: {
          id: input.id,
          organization_id: store.organizationId,
          name: input.name,
          name_kana: input.nameKana,
          company: input.company,
          phone_e164: input.phoneE164,
          email: input.email,
          birthday: toDate(input.birthday),
          allergies: input.allergies,
          preferences: input.preferences,
          note: input.note,
          tags: input.tags,
          is_vip: input.isVip,
        },
        skipDuplicates: true,
      });
      if (count === 1) {
        // #2393 店舗が入力した項目を、予約から自動で加えた内容と見分けるために残す
        const filled = input.allergies.length > 0 ? ['allergies'] : [];
        return this.record(tx, store, 'guest.created', input.id, {
          [FILLED]: filled,
          [CONTACTS]: (['phoneE164', 'email'] as const).filter(
            (field) => input[field],
          ),
        });
      }
      // 送り直しなら済んでいる。ほかの会社の ID を当てられても、あることは教えない
      const group = await this.guests.findGroup(
        tx,
        store.organizationId,
        input.id,
      );
      if (!group) throw conflict('ALREADY_EXISTS');
    });
  }

  async update(
    store: StoreContext,
    guestId: string,
    { lockNo, ...input }: UpdateGuestInput,
  ): Promise<void> {
    const fields = fieldsOf(input);
    if (fields.length === 0) return;
    this.refuseHidden(store, fields);
    await this.transaction.run(async (tx) => {
      const group = await this.lockGroup(tx, store, guestId);
      if (group.root.lock_no !== lockNo) throw conflict('EDITED_BY_OTHERS');
      await this.write(tx, store, group, input);
    });
  }

  /**
   * #2267 通知が未達だったお客様の連絡先を、確認した新しい値に更新する。更新する項目が無ければ何もしない。
   * 変更する権限が無ければ断る（予約だけを更新すると、次の予約でも同じ宛先へ送信してしまう）
   */
  async correctContact(
    store: StoreContext,
    guestId: string,
    contact: Pick<UpdateGuestInput, 'phoneE164' | 'email'>,
  ): Promise<void> {
    if (!store.permissions.has('guest:write')) {
      throw forbidden('PERMISSION_DENIED');
    }
    await this.transaction.run(async (tx) => {
      const group = await this.lockGroup(tx, store, guestId);
      const changed: typeof contact = {};
      for (const field of ['phoneE164', 'email'] as const) {
        const value = contact[field];
        if (value === undefined) continue;
        if (value !== firstOf(group, COLUMN_OF[field])) changed[field] = value;
      }
      if (fieldsOf(changed).length === 0) return;
      await this.write(tx, store, group, changed);
    });
  }

  private async write(
    tx: Tx,
    store: StoreContext,
    group: GuestGroup,
    input: Changes,
  ): Promise<void> {
    const fields = fieldsOf(input);
    const data: Prisma.guestsUpdateInput = Object.fromEntries(
      fields.map((field) => {
        const value = input[field];
        return [
          COLUMN_OF[field],
          field === 'birthday' ? toDate(input.birthday) : value || null,
        ];
      }),
    );
    if (input.isVip !== undefined) data.is_vip = input.isVip;
    await tx.guests.update({
      where: { id: group.root.id },
      data: { ...data, ...touched() },
      select: { id: true },
    });
    await this.clearMerged(tx, group, input);
    await this.record(tx, store, 'guest.updated', group.root.id, {
      fields: fields.sort(),
    });
  }

  async block(
    store: StoreContext,
    guestId: string,
    { isBlocked, reason }: BlockGuestInput,
  ): Promise<void> {
    await this.transaction.run(async (tx) => {
      const group = await this.lockGroup(tx, store, guestId);
      if (!isBlocked) {
        await tx.guests.updateMany({
          where: { id: { in: groupIds(group) } },
          data: { is_blocked: false, blocked_reason: null },
        });
      }
      await tx.guests.update({
        where: { id: group.root.id },
        data: {
          is_blocked: isBlocked,
          blocked_reason: isBlocked ? reason : null,
          ...touched(),
        },
        select: { id: true },
      });
      await this.record(
        tx,
        store,
        isBlocked ? 'guest.blocked' : 'guest.unblocked',
        group.root.id,
      );
    });
  }

  /**
   * other を guest にまとめる。行も予約も動かさず、指す先だけを変えるので、`split` で元に戻る。
   * other が既に何人かをまとめていたら、その人たちも一緒に移す（指す先は常に 1 段）。
   */
  async merge(
    store: StoreContext,
    guestId: string,
    otherId: string,
  ): Promise<void> {
    await this.transaction.run(async (tx) => {
      const [main, other] = await this.lockPair(tx, store, guestId, otherId);
      if (main.root.id === other.root.id) return;
      await tx.guests.updateMany({
        where: { id: { in: groupIds(other) } },
        data: { merged_into_id: main.root.id, ...touched() },
      });
      await tx.guests.update({
        where: { id: main.root.id },
        data: touched(),
        select: { id: true },
      });
      await this.guests.recount(tx, main.root.id);
      await this.guests.syncMarketing(tx, main.root.id);
      await this.record(tx, store, 'guest.merged', main.root.id, {
        otherGuestIds: groupIds(other),
      });
    });
  }

  async split(
    store: StoreContext,
    guestId: string,
    otherId: string,
  ): Promise<void> {
    await this.transaction.run(async (tx) => {
      const group = await this.lockGroup(tx, store, guestId);
      if (!group.merged.some((row) => row.id === otherId)) {
        throw notFound('GUEST_NOT_FOUND');
      }
      await tx.guests.update({
        where: { id: otherId },
        data: { merged_into_id: null, ...touched() },
        select: { id: true },
      });
      await tx.guests.update({
        where: { id: group.root.id },
        data: touched(),
        select: { id: true },
      });
      await this.guests.recount(tx, group.root.id);
      await this.guests.recount(tx, otherId);
      await this.guests.syncMarketing(tx, group.root.id);
      await this.guests.syncMarketing(tx, otherId);
      await this.record(tx, store, 'guest.split', group.root.id, {
        otherGuestIds: [otherId],
      });
    });
  }

  /**
   * お知らせの同意と配信停止。いまの値だけでなく、いつ・どう申し出を受けたかを残す
   * （送ってよいかを問われたときに、同意の記録を示す）
   */
  async setMarketing(
    store: StoreContext,
    guestId: string,
    { isGranted, via }: MarketingConsentInput,
  ): Promise<void> {
    await this.transaction.run(async (tx) => {
      const { root } = await this.lockGroup(tx, store, guestId);
      if (root.marketing_opt_in === isGranted) return;
      await tx.guest_consents.create({
        data: {
          store_id: store.storeId,
          guest_id: root.id,
          kind: 'marketing',
          version: '1',
          is_granted: isGranted,
          channel: `staff_${via}`,
        },
        select: { id: true },
      });
      await tx.guests.update({
        where: { id: root.id },
        data: { marketing_opt_in: isGranted, ...touched() },
        select: { id: true },
      });
      await this.record(
        tx,
        store,
        isGranted ? 'guest.marketing_granted' : 'guest.marketing_revoked',
        root.id,
      );
    });
  }

  /** 見えていない項目は直せない。伏せたまま保存すると «空» で上書きしてしまう */
  private refuseHidden(
    { permissions }: StoreContext,
    fields: readonly Field[],
  ) {
    const hidden: readonly string[] = hiddenFieldsOf(
      GUEST_PROFILE_FIELDS,
      permissions,
    );
    if (fields.some((field) => hidden.includes(field))) {
      throw forbidden('PERMISSION_DENIED');
    }
  }

  /**
   * 空にした項目・外したフラグは、まとめた人からも消す。残すと «消したのにまた出る» になる。
   * 値を書いたときは、まとめた人の値はそのまま（まとめ役の値が先に出る）。
   */
  private async clearMerged(
    tx: Tx,
    { merged }: GuestGroup,
    input: Changes,
  ): Promise<void> {
    const kept = (list: readonly string[] | undefined, own: string[]) =>
      list ? own.filter((item) => list.includes(item)) : own;
    for (const row of merged) {
      const data: Prisma.guestsUpdateInput = {
        allergies: kept(input.allergies, row.allergies),
        tags: kept(input.tags, row.tags),
        ...(input.isVip === false ? { is_vip: false } : {}),
      };
      for (const field of [
        'nameKana',
        'company',
        'phoneE164',
        'email',
        'birthday',
        'preferences',
      ] as const) {
        const value = input[field];
        if (value === null || value === '') data[COLUMN_OF[field]] = null;
      }
      await tx.guests.update({
        where: { id: row.id },
        data,
        select: { id: true },
      });
    }
  }

  private async lockGroup(
    tx: Tx,
    { organizationId }: StoreContext,
    guestId: string,
  ): Promise<GuestGroup> {
    const read = () => this.guests.findGroup(tx, organizationId, guestId);
    const seen = await read();
    if (!seen) throw notFound('GUEST_NOT_FOUND');
    await this.guests.lock(tx, organizationId, groupIds(seen));
    // 待っている間に、ほかの人がまとめた・分けたかもしれない
    const group = await read();
    if (!group || group.root.id !== seen.root.id) {
      throw conflict('EDITED_BY_OTHERS');
    }
    return group;
  }

  private async lockPair(
    tx: Tx,
    store: StoreContext,
    guestId: string,
    otherId: string,
  ): Promise<[GuestGroup, GuestGroup]> {
    const { organizationId } = store;
    const read = async () => [
      await this.guests.findGroup(tx, organizationId, guestId),
      await this.guests.findGroup(tx, organizationId, otherId),
    ];
    const seen = (await read()).filter((group) => group !== null);
    if (seen.length !== 2) throw notFound('GUEST_NOT_FOUND');
    // 2 人ぶんを 1 度に、いつも同じ順で取る。A→B と B→A が同時に来ても止まらない
    await this.guests.lock(
      tx,
      organizationId,
      seen.flatMap((group) => groupRows(group).map((row) => row.id)),
    );
    const [main, other] = await read();
    if (main?.root.id !== seen[0].root.id || other?.root.id !== seen[1].root.id)
      throw conflict('EDITED_BY_OTHERS');
    return [main, other];
  }

  private record(
    tx: Tx,
    { organizationId, storeId }: StoreContext,
    action: string,
    guestId: string,
    detail: { [key: string]: string[] } = {},
  ): Promise<void> {
    return this.audit.record(tx, {
      organizationId,
      storeId,
      action,
      targetType: 'guest',
      targetId: guestId,
      detail,
    });
  }
}

const touched = () => ({ updated_at: new Date(), lock_no: { increment: 1 } });
const toDate = (date: string | null | undefined) =>
  date ? new Date(date) : null;
