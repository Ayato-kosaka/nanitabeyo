import { Injectable } from '@nestjs/common';
import type { GuestVisit } from '@shared/contracts/guests';
import { type guests, Prisma } from '../../../../../shared/prisma/client';
import type { Tx } from '../../../core/business';
import type { DuplicateRow } from './duplicate-groups';
import { keyOf } from './guest-search';
import type { GuestGroup } from './guest-view';

/** 来店として数える状態 */
const VISITED = Prisma.sql`('seated', 'paid', 'left')`;
const uuids = (ids: readonly string[]) => Prisma.sql`${[...ids]}::uuid[]`;

export type VisitRow = Omit<GuestVisit, 'bill' | 'storeName'> & {
  storeId: string;
  storeName: string | null;
  billAmount: number | null;
  billCurrency: string;
};

/** #2194 顧客の読み書き（`booking.guests`）。同じ事業者の外の行は、どの関数も返さない */
@Injectable()
export class GuestsRepository {
  /** まとめられた人の ID で引いても、まとめ役から返す。消した客・ほかの事業者の客は null */
  async findGroup(
    tx: Tx,
    organizationId: string,
    guestId: string,
    options: { includeErased?: boolean } = {},
  ): Promise<GuestGroup | null> {
    const row = await tx.guests.findFirst({
      where: {
        id: guestId,
        organization_id: organizationId,
        ...(options.includeErased ? {} : { anonymized_at: null }),
      },
    });
    if (!row) return null;
    const [group] = await this.readGroups(tx, organizationId, [
      row.merged_into_id ?? row.id,
    ]);
    return group ?? null;
  }

  /** 並びは ids のまま */
  async readGroups(
    tx: Tx,
    organizationId: string,
    ids: readonly string[],
  ): Promise<GuestGroup[]> {
    if (ids.length === 0) return [];
    const rows = await tx.guests.findMany({
      where: {
        organization_id: organizationId,
        OR: [{ id: { in: [...ids] } }, { merged_into_id: { in: [...ids] } }],
      },
      orderBy: [{ created_at: 'asc' }, { id: 'asc' }],
    });
    return ids.flatMap((id) => {
      const root = rows.find((row) => row.id === id && !row.merged_into_id);
      return root
        ? [{ root, merged: rows.filter((row) => row.merged_into_id === id) }]
        : [];
    });
  }

  /** 書く前に、まとめ役の行を取る。統合と編集が同時に来ても、片方の結果が消えない */
  async lock(tx: Tx, organizationId: string, ids: readonly string[]) {
    await tx.$queryRaw`
      SELECT id FROM booking.guests WHERE organization_id = ${organizationId}::uuid AND id = ANY(${uuids(ids)})
      ORDER BY id FOR UPDATE`;
  }

  /** 同じ電話・メールを持つ人（まとめ役の ID）。来店の近い順 */
  async findByContact(
    tx: Tx,
    organizationId: string,
    contact: { phoneE164: string | null; email: string | null },
    exceptId: string | null = null,
  ): Promise<GuestGroup[]> {
    const { phoneE164, email } = contact;
    if (!phoneE164 && !email) return [];
    const rows = await tx.$queryRaw<{ id: string }[]>`
      SELECT r.id FROM (
        SELECT DISTINCT COALESCE(g.merged_into_id, g.id) AS id FROM booking.guests g
        WHERE g.organization_id = ${organizationId}::uuid AND g.anonymized_at IS NULL
          AND (g.phone_e164 = ${phoneE164}::text OR g.email = ${email}::text::extensions.citext)
      ) found JOIN booking.guests r ON r.id = found.id
      WHERE r.anonymized_at IS NULL AND r.id IS DISTINCT FROM ${exceptId}::uuid
      ORDER BY r.last_visit_at DESC NULLS LAST, r.created_at, r.id LIMIT 20`;
    return this.readGroups(
      tx,
      organizationId,
      rows.map((row) => row.id),
    );
  }

  /** 名前か読みが同じ人。電話もメールも違うときの «同じ人かもしれない» */
  async findByName(
    tx: Tx,
    organizationId: string,
    guest: Pick<guests, 'id' | 'name' | 'name_kana'>,
  ): Promise<string[]> {
    const rows = await tx.$queryRaw<{ id: string }[]>`
      SELECT g.id FROM booking.guests g
      WHERE g.organization_id = ${organizationId}::uuid AND g.merged_into_id IS NULL AND g.anonymized_at IS NULL
        AND g.id <> ${guest.id}::uuid
        AND (regexp_replace(g.name, '[[:space:]]', '', 'g') = regexp_replace(${guest.name}, '[[:space:]]', '', 'g')
          OR (g.name_kana IS NOT NULL AND char_length(g.name_kana) >= 5
            AND regexp_replace(g.name_kana, '[[:space:]]', '', 'g') = regexp_replace(${guest.name_kana}::text, '[[:space:]]', '', 'g')))
      ORDER BY g.last_visit_at DESC NULLS LAST, g.id LIMIT 5`;
    return rows.map((row) => row.id);
  }

  /** 予約から数え直す。足し引きにすると、押し間違いの取り消しや統合のたびにずれていく */
  async recount(tx: Tx, rootId: string): Promise<void> {
    await tx.$executeRaw`
      UPDATE booking.guests t SET
        visit_count = c.visits, no_show_count = c.no_shows, cancel_count = c.cancels,
        total_spend_amount = c.spend, first_visit_at = c.first_at, last_visit_at = c.last_at
      FROM (
        SELECT count(*) FILTER (WHERE r.status IN ${VISITED})::int AS visits,
          count(*) FILTER (WHERE r.status = 'no_show')::int AS no_shows,
          count(*) FILTER (WHERE r.status = 'cancelled' AND r.cancelled_by = 'guest' AND r.confirmed_at IS NOT NULL)::int AS cancels,
          COALESCE(sum(r.bill_amount) FILTER (WHERE r.status IN ${VISITED}), 0)::bigint AS spend,
          min(r.start_at) FILTER (WHERE r.status IN ${VISITED}) AS first_at,
          max(r.start_at) FILTER (WHERE r.status IN ${VISITED}) AS last_at
        FROM booking.reservations r
        WHERE r.guest_id IN (SELECT g.id FROM booking.guests g WHERE g.id = ${rootId}::uuid OR g.merged_into_id = ${rootId}::uuid)
      ) c
      WHERE t.id = ${rootId}::uuid`;
  }

  async readVisits(
    tx: Tx,
    guestIds: readonly string[],
    page: { after: { startMs: number; id: string } | null; limit: number },
  ): Promise<VisitRow[]> {
    const { after } = page;
    return tx.$queryRaw<VisitRow[]>`
      SELECT r.id AS "reservationId", r.code, r.store_id AS "storeId",
        COALESCE(s.display_name, m.name) AS "storeName",
        to_char(r.service_date, 'YYYY-MM-DD') AS "serviceDate",
        (extract(epoch FROM r.start_at) * 1000)::double precision AS "startMs",
        r.party_size AS "partySize", r.status, r.source, r.occasion, r.allergies,
        r.guest_request AS "guestRequest", r.staff_note AS "staffNote",
        r.bill_amount::double precision AS "billAmount", r.bill_currency AS "billCurrency", r.cancelled_by AS "cancelledBy",
        ARRAY(SELECT t.name FROM booking.reservation_tables x JOIN booking.tables t ON t.id = x.table_id
          WHERE x.reservation_id = r.id ORDER BY t.sort_order, t.name) AS tables,
        ARRAY(SELECT c.name FROM booking.reservation_courses c WHERE c.reservation_id = r.id ORDER BY c.id) AS courses
      FROM booking.reservations r JOIN business.stores s ON s.id = r.store_id
        LEFT JOIN restaurants m ON m.id = s.restaurant_id
      WHERE r.guest_id = ANY(${uuids(guestIds)}) AND r.status NOT IN ('hold', 'deleted')
        AND ${
          after
            ? Prisma.sql`(r.start_at, r.id) < (to_timestamp(${after.startMs}::double precision / 1000), ${after.id}::uuid)`
            : Prisma.sql`true`
        }
      ORDER BY r.start_at DESC, r.id DESC LIMIT ${page.limit}`;
  }

  /** いつもの席・人数・コースと、この店で使った額 */
  async readHabits(tx: Tx, storeId: string, guestIds: readonly string[]) {
    const visits = Prisma.sql`
      SELECT r.id, r.party_size, r.bill_amount, r.bill_currency FROM booking.reservations r
      WHERE r.store_id = ${storeId}::uuid AND r.guest_id = ANY(${uuids(guestIds)}) AND r.status IN ${VISITED}`;
    const [row] = await tx.$queryRaw<
      {
        tables: string[];
        courses: string[];
        partySize: number | null;
        spend: { amount: number; currency: string; visits: number } | null;
      }[]
    >`
      WITH visits AS (${visits}),
      often_tables AS (
        SELECT t.name, count(*) AS n FROM visits v JOIN booking.reservation_tables x ON x.reservation_id = v.id
          JOIN booking.tables t ON t.id = x.table_id GROUP BY t.id, t.name HAVING count(*) >= 2 ORDER BY n DESC, t.name LIMIT 2),
      often_courses AS (
        SELECT c.name, count(*) AS n FROM visits v JOIN booking.reservation_courses c ON c.reservation_id = v.id
          GROUP BY c.name HAVING count(*) >= 2 ORDER BY n DESC, c.name LIMIT 2)
      SELECT ARRAY(SELECT name FROM often_tables) AS tables, ARRAY(SELECT name FROM often_courses) AS courses,
        (SELECT v.party_size FROM visits v GROUP BY v.party_size HAVING count(*) >= 2 ORDER BY count(*) DESC, v.party_size LIMIT 1) AS "partySize",
        (SELECT json_build_object('amount', sum(v.bill_amount), 'currency', v.bill_currency, 'visits', count(*)) FROM visits v
          WHERE v.bill_amount IS NOT NULL GROUP BY v.bill_currency ORDER BY count(*) DESC, v.bill_currency LIMIT 1) AS spend`;
    return row;
  }

  async readTags(tx: Tx, organizationId: string): Promise<string[]> {
    const rows = await tx.$queryRaw<{ tag: string }[]>`
      SELECT x.tag FROM booking.guests g CROSS JOIN LATERAL unnest(g.tags) AS x(tag)
      WHERE g.organization_id = ${organizationId}::uuid AND g.anonymized_at IS NULL
      GROUP BY x.tag ORDER BY count(*) DESC, x.tag LIMIT 20`;
    return rows.map((row) => row.tag);
  }

  /**
   * お知らせを受け取るかを、同意の記録の最新のものに合わせる。統合・分割・新しい同意のあとに呼ぶ。
   * 記録の無い客（前の台帳から移した客など）は、いまの値のまま
   */
  async syncMarketing(tx: Tx, rootId: string): Promise<void> {
    await tx.$executeRaw`
      UPDATE booking.guests t SET marketing_opt_in = c.is_granted
      FROM (
        SELECT n.is_granted FROM booking.guest_consents n
        WHERE n.kind = 'marketing' AND n.guest_id IN (
          SELECT g.id FROM booking.guests g WHERE g.id = ${rootId}::uuid OR g.merged_into_id = ${rootId}::uuid)
        ORDER BY n.created_at DESC, n.id DESC LIMIT 1
      ) c
      WHERE t.id = ${rootId}::uuid AND t.anonymized_at IS NULL AND t.marketing_opt_in <> c.is_granted`;
  }

  async lastMarketingAt(
    tx: Tx,
    guestIds: readonly string[],
  ): Promise<number | null> {
    const row = await tx.guest_consents.findFirst({
      where: { guest_id: { in: [...guestIds] }, kind: 'marketing' },
      orderBy: [{ created_at: 'desc' }, { id: 'desc' }],
      select: { created_at: true },
    });
    return row?.created_at.getTime() ?? null;
  }

  /** 電話・メール・名前・読みのどれかが、ほかの顧客と重なっている行。まとめ役の ID と一緒に返す */
  async readSharedRows(
    tx: Tx,
    organizationId: string,
    limits: { shared: number; name: number; kana: number; rows: number },
  ): Promise<DuplicateRow[]> {
    return tx.$queryRaw<DuplicateRow[]>`
      WITH r AS (
        SELECT COALESCE(g.merged_into_id, g.id) AS root, g.name, g.name_kana, g.phone_e164, g.email::text AS email,
          ${keyOf(Prisma.sql`g.name`)} AS name_key, ${keyOf(Prisma.sql`g.name_kana`)} AS kana_key
        FROM booking.guests g WHERE g.organization_id = ${organizationId}::uuid AND g.anonymized_at IS NULL
      ), keys AS (
        SELECT root, 'p' || phone_e164 AS key FROM r WHERE phone_e164 IS NOT NULL
        UNION SELECT root, 'e' || lower(email) FROM r WHERE email IS NOT NULL
        UNION SELECT root, 'n' || name_key FROM r WHERE char_length(name_key) >= ${limits.name}
        UNION SELECT root, 'k' || kana_key FROM r WHERE char_length(kana_key) >= ${limits.kana}
      ), shared AS (
        SELECT key FROM keys GROUP BY key HAVING count(*) BETWEEN 2 AND ${limits.shared}
      )
      SELECT r.root AS "rootId", r.name, r.name_kana AS "nameKana", r.phone_e164 AS phone, r.email
      FROM r WHERE r.root IN (SELECT k.root FROM keys k JOIN shared s ON s.key = k.key)
      ORDER BY r.root LIMIT ${limits.rows}`;
  }
}
