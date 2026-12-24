import { Injectable } from '@nestjs/common';
import type {
  GuestContact,
  GuestDetail,
  GuestList,
  GuestListInput,
  GuestLookup,
  GuestLookupInput,
  GuestVisit,
  GuestVisits,
} from '@shared/contracts/guests';
import type { pageInput } from '@shared/contracts/common';
import { toServiceTime } from '@shared/domain/serviceDate';
import type { z } from 'zod';
import {
  AuditService,
  BusinessTransaction,
  notFound,
  type StoreContext,
} from '../../../core/business';
import {
  decodeCursor,
  encodeCursor,
  listQuery,
  type ListedGuest,
} from './guest-search';
import {
  duplicateReason,
  firstOf,
  firstVisitOf,
  type GuestGroup,
  groupIds,
  groupRows,
  hiddenFrom,
  isoDate,
  toCard,
  toMaskedContact,
  type Viewer,
} from './guest-view';
import { GuestsRepository, type VisitRow } from './guests.repository';

const LOOKUP_LIMIT = 5;

export function viewerOf(store: StoreContext): Viewer {
  const nowMs = Date.now();
  return {
    permissions: store.permissions,
    nowMs,
    today: toServiceTime(new Date(nowMs), store.timezone, 24).serviceDate,
  };
}

/** #2194 顧客を見る。見る人の権限に無い項目は、ここで伏せてから返す */
@Injectable()
export class GuestsService {
  constructor(
    private readonly transaction: BusinessTransaction,
    private readonly guests: GuestsRepository,
    private readonly audit: AuditService,
  ) {}

  async list(store: StoreContext, input: GuestListInput): Promise<GuestList> {
    const { db } = this.transaction;
    const viewer = viewerOf(store);
    const [rows, tags] = await Promise.all([
      this.search(store, input, viewer),
      this.guests.readTags(db, store.organizationId),
    ]);
    const page = rows.slice(0, input.limit);
    const groups = await this.guests.readGroups(
      db,
      store.organizationId,
      page.map((row) => row.id),
    );
    const last = page.at(-1);
    return {
      items: groups.map((group) => toCard(group, viewer)),
      nextCursor:
        rows.length > input.limit && last
          ? encodeCursor([last.sort_value, last.id])
          : null,
      total: rows[0]?.total ?? 0,
      hidden: hiddenFrom(store.permissions),
      tags,
    };
  }

  async lookup(
    store: StoreContext,
    input: GuestLookupInput,
  ): Promise<GuestLookup> {
    const { db } = this.transaction;
    const viewer = viewerOf(store);
    const { organizationId } = store;
    const groups =
      input.phone || input.email
        ? await this.guests.findByContact(db, organizationId, {
            phoneE164: input.phone ?? null,
            email: input.email ?? null,
          })
        : await this.guests.readGroups(
            db,
            organizationId,
            (
              await this.search(
                store,
                { q: input.q, sort: 'last_visit', limit: LOOKUP_LIMIT },
                viewer,
              )
            ).map((row) => row.id),
          );
    const canReadContact = store.permissions.has('guest:read_contact');
    const canReadSensitive = store.permissions.has('guest:read_sensitive');
    return {
      items: groups.slice(0, LOOKUP_LIMIT).map((group) => ({
        ...toCard(group, viewer),
        phoneE164: canReadContact ? firstOf(group, 'phone_e164') : null,
        email: canReadContact ? firstOf(group, 'email') : null,
        preferences: canReadSensitive ? firstOf(group, 'preferences') : null,
        note: canReadSensitive ? firstOf(group, 'note') : null,
      })),
    };
  }

  async detail(store: StoreContext, guestId: string): Promise<GuestDetail> {
    const { db } = this.transaction;
    const { permissions, storeId } = store;
    const viewer = viewerOf(store);
    const group = await this.find(store, guestId);
    const [duplicates, habits] = await Promise.all([
      this.findDuplicates(store, group),
      this.guests.readHabits(db, storeId, groupIds(group)),
    ]);
    const canReadSensitive = permissions.has('guest:read_sensitive');
    const sensitive = <T>(value: T) => (canReadSensitive ? value : null);
    const { root, merged } = group;
    return {
      ...toCard(group, viewer),
      lockNo: root.lock_no,
      contact: toMaskedContact(group),
      birthday: isoDate(firstOf(group, 'birthday')),
      preferences: sensitive(firstOf(group, 'preferences')),
      note: sensitive(root.note),
      blockedReason: sensitive(firstOf(group, 'blocked_reason')),
      marketingOptIn: root.marketing_opt_in,
      cancelCount: root.cancel_count,
      firstVisitMs: firstVisitOf(group),
      importedVisitCount: groupRows(group).reduce(
        (sum, row) => sum + row.imported_visit_count,
        0,
      ),
      spend: permissions.has('analytics:read_sales') ? habits.spend : null,
      usual: {
        tables: habits.tables,
        partySize: habits.partySize,
        courses: habits.courses,
      },
      merged: merged.map((row) => ({
        id: row.id,
        name: row.name,
        phoneLast4: row.phone_e164?.slice(-4) ?? null,
        note: sensitive(row.note),
        preferences: sensitive(row.preferences),
      })),
      duplicates: duplicates.map((other) => ({
        ...toCard(other, viewer),
        reason: duplicateReason(group, other),
      })),
      isAnonymized: root.anonymized_at !== null,
      createdMs: root.created_at.getTime(),
      hidden: hiddenFrom(permissions),
    };
  }

  async visits(
    store: StoreContext,
    guestId: string,
    page: z.output<typeof pageInput>,
  ): Promise<GuestVisits> {
    const group = await this.find(store, guestId);
    const cursor = decodeCursor(page.cursor);
    const rows = await this.guests.readVisits(
      this.transaction.db,
      groupIds(group),
      {
        after: cursor && { startMs: Number(cursor[0]), id: cursor[1] },
        limit: page.limit + 1,
      },
    );
    const items = rows.slice(0, page.limit);
    const last = items.at(-1);
    return {
      items: items.map((row) => toVisit(row, store)),
      nextCursor:
        rows.length > page.limit && last
          ? encodeCursor([last.startMs, last.reservationId])
          : null,
    };
  }

  /** 連絡先を丸ごと見せる。だれがだれのを見たかを残す（値は残さない） */
  async contact(store: StoreContext, guestId: string): Promise<GuestContact> {
    const { root, merged } = await this.find(store, guestId);
    await this.transaction.run((tx) =>
      this.audit.record(tx, {
        organizationId: store.organizationId,
        storeId: store.storeId,
        action: 'guest.contact_viewed',
        targetType: 'guest',
        targetId: root.id,
      }),
    );
    const contactOf = (row: typeof root) => ({
      phoneE164: row.phone_e164,
      email: row.email,
    });
    return {
      ...contactOf(root),
      others: merged
        .filter((row) => row.phone_e164 ?? row.email)
        .map((row) => ({ name: row.name, ...contactOf(row) })),
    };
  }

  private async find(store: StoreContext, guestId: string) {
    const group = await this.guests.findGroup(
      this.transaction.db,
      store.organizationId,
      guestId,
    );
    if (!group) throw notFound('GUEST_NOT_FOUND');
    return group;
  }

  private search(
    store: StoreContext,
    input: GuestListInput,
    { today }: Viewer,
  ): Promise<ListedGuest[]> {
    return this.transaction.db.$queryRaw<ListedGuest[]>(
      listQuery(store.organizationId, input, {
        canReadContact: store.permissions.has('guest:read_contact'),
        canReadSensitive: store.permissions.has('guest:read_sensitive'),
        today,
      }),
    );
  }

  /** 同じ番号・メール・名前の人。まとめるかは店の人が決める */
  private async findDuplicates(
    { organizationId }: StoreContext,
    group: GuestGroup,
  ): Promise<GuestGroup[]> {
    const { db } = this.transaction;
    const [byContact, byName] = await Promise.all([
      this.guests.findByContact(
        db,
        organizationId,
        {
          phoneE164: firstOf(group, 'phone_e164'),
          email: firstOf(group, 'email'),
        },
        group.root.id,
      ),
      this.guests.findByName(db, organizationId, group.root),
    ]);
    const known = new Set(byContact.map(({ root }) => root.id));
    const others = await this.guests.readGroups(
      db,
      organizationId,
      byName.filter((id) => !known.has(id)),
    );
    return [...byContact, ...others].slice(0, 10);
  }
}

/** ほかの店の来店は «いつ・何名» まで。店ごとのメモと売上は、その店の人だけが見る */
function toVisit(row: VisitRow, store: StoreContext): GuestVisit {
  const { storeId, billAmount, billCurrency, storeName, ...visit } = row;
  if (storeId !== store.storeId) {
    return {
      ...visit,
      storeName,
      code: '',
      tables: [],
      courses: [],
      occasion: null,
      allergies: [],
      guestRequest: null,
      staffNote: null,
      bill: null,
    };
  }
  const canReadSensitive = store.permissions.has('guest:read_sensitive');
  return {
    ...visit,
    storeName: null,
    ...(canReadSensitive
      ? {}
      : { occasion: null, allergies: [], guestRequest: null, staffNote: null }),
    bill:
      billAmount !== null && store.permissions.has('analytics:read_sales')
        ? { amount: billAmount, currency: billCurrency }
        : null,
  };
}
