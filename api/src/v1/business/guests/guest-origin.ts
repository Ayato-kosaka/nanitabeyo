import { GUEST_LINK_JOB } from '@shared/domain/ledger/types';
import { type guests, Prisma } from '../../../../../shared/prisma/client';
import type { Tx } from '../../../core/business';
import { type JobSummary, newGuestIdOf } from '../stores/imports/import-rows';

/**
 * #2393 顧客と予約の結び付きと、顧客の内容が、どこから来たかを記録で調べる。
 *
 * 【設計】記録で確かめられたものだけを «自動» と答える。確かめられないもの（記録の無い時期の登録など）を
 * 自動とみなすと、店舗が登録した顧客やアレルギーを消してしまう。
 */
const { sql } = Prisma;
const uuids = (ids: readonly string[]) => sql`${[...ids]}::uuid[]`;
/** 顧客の登録の記録（`guest.created`）に、店舗がアレルギーを入力したかを、項目の名前で残す欄 */
export const FILLED = 'filled';
/** 同じ記録に、店舗が入力した連絡先の項目の名前を残す欄。欄の無い記録は、店舗が入力したものとみなす（#2405） */
export const CONTACTS = 'contacts';

/**
 * #2405 この予約の取り込みが、予約と一緒に登録した顧客か。顧客の ID は、取り込みの ID と登録の順番から決まるため、
 * 計算し直して確かめる（店舗が登録した顧客に結び付けた予約と区別する）
 */
async function isImportedWith(
  tx: Tx,
  reservationId: string,
  guestId: string,
): Promise<boolean> {
  const jobs = await tx.import_jobs.findMany({
    where: { import_rows: { some: { target_id: reservationId } } },
    select: { id: true, summary: true },
  });
  return jobs.some(({ id, summary }) => {
    const { newGuests = 0 } = summary as JobSummary;
    return Array.from({ length: newGuests }).some(
      (_, index) => newGuestIdOf(id, index) === guestId,
    );
  });
}

/** 予約の結び付け、または予約の取り込みが、この顧客を自動で登録したか（`g` は booking.guests） */
const isAutoCreated = (
  reservationId: string,
  organizationId: string,
  isImported: boolean,
) => {
  const isLinkedHere = sql`e.actor_kind = 'system' AND e.actor_name = ${GUEST_LINK_JOB}
    AND e.changes #>> '{guestId,to}' = g.id::text AND e.occurred_at <= g.created_at`;
  return sql`(${isImported} OR EXISTS (SELECT 1 FROM booking.reservation_events e
      WHERE e.reservation_id = ${reservationId}::uuid AND ${isLinkedHere})
    OR EXISTS (SELECT 1 FROM booking.reservation_events e
      WHERE e.store_id IN (SELECT s.id FROM business.stores s WHERE s.organization_id = ${organizationId}::uuid)
        AND e.batch_id IS NOT NULL AND ${isLinkedHere}))`;
};

/**
 * 顧客を自動で決めた予約で、その後に変わった連絡先。担当者が顧客を選択した予約と、だれが決めたか分からない
 * 予約は空。#2405 付け替えを元に戻した操作は、顧客の選択ではないので、その前にいまの顧客を決めた記録で判定する
 */
export async function readCorrected(
  tx: Tx,
  reservationId: string,
): Promise<('guestPhoneE164' | 'guestEmail')[]> {
  const rows = await tx.$queryRaw<{ field: 'guestPhoneE164' | 'guestEmail' }[]>`
    WITH linked AS (
      SELECT e.id, e.actor_kind FROM booking.reservation_events e JOIN booking.reservations r ON r.id = e.reservation_id
      WHERE r.id = ${reservationId}::uuid AND e.kind <> 'undone'
        AND COALESCE(e.changes #>> '{guestId,to}', e.changes #>> '{row,to,guestId}') = r.guest_id::text
      ORDER BY e.id DESC LIMIT 1)
    SELECT DISTINCT f.field FROM linked l
      JOIN booking.reservation_events e ON e.reservation_id = ${reservationId}::uuid AND e.id > l.id
      CROSS JOIN unnest(ARRAY['guestPhoneE164', 'guestEmail']) AS f(field)
    WHERE l.actor_kind = 'system' AND jsonb_exists(e.changes, f.field)`;
  return rows.map((row) => row.field);
}

/** この予約が以前に結び付いていた顧客。いまの顧客は含まない */
export async function readLeft(
  tx: Tx,
  reservationId: string,
): Promise<string[]> {
  const rows = await tx.$queryRaw<{ id: string }[]>`
    SELECT DISTINCT e.changes #>> '{guestId,from}' AS id
    FROM booking.reservation_events e JOIN booking.reservations r ON r.id = e.reservation_id
    WHERE r.id = ${reservationId}::uuid AND e.changes #>> '{guestId,from}' IS NOT NULL
      AND e.changes #>> '{guestId,from}' IS DISTINCT FROM r.guest_id::text
    ORDER BY id`;
  return rows.map((row) => row.id);
}

/**
 * 自動で登録され、店舗が一度も編集しておらず、予約が残っていない顧客か。
 * お知らせに同意した顧客は、同意した連絡先の持ち主として残す（消すと、同意の記録を示せなくなる）
 * @param reservationId 別の顧客へ結び付けた予約、またはこれから結び付ける予約。この予約は数えない
 */
export async function isLeftover(
  tx: Tx,
  { id, organization_id: organizationId }: guests,
  reservationId: string,
): Promise<boolean> {
  const isImported = await isImportedWith(tx, reservationId, id);
  const rows = await tx.$queryRaw<{ id: string }[]>`
    SELECT g.id FROM booking.guests g
    WHERE g.id = ${id}::uuid
      AND NOT EXISTS (SELECT 1 FROM booking.guests m WHERE m.merged_into_id = g.id)
      AND NOT EXISTS (SELECT 1 FROM booking.reservations r
        WHERE r.guest_id = g.id AND r.id IS DISTINCT FROM ${reservationId}::uuid)
      AND NOT EXISTS (SELECT 1 FROM booking.waitlist w WHERE w.guest_id = g.id)
      AND NOT EXISTS (SELECT 1 FROM booking.guest_consents c WHERE c.guest_id = g.id AND c.kind = 'marketing')
      AND NOT EXISTS (SELECT 1 FROM booking.import_rows i WHERE i.target_id = g.id)
      AND NOT EXISTS (SELECT 1 FROM business.audit_logs a
        WHERE a.organization_id = ${organizationId}::uuid AND a.created_at >= g.created_at - interval '1 hour'
          AND a.target_type = 'guest' AND a.action NOT IN ('guest.contact_viewed', 'guest.notes_viewed')
          AND (a.target_id = g.id::text OR jsonb_exists(a.detail -> 'otherGuestIds', g.id::text)))
      AND ${isAutoCreated(reservationId, organizationId, isImported)}`;
  return rows.length > 0;
}

/**
 * 顧客のアレルギーのうち、離れた予約だけから加えたもの。店舗が保存したもの・取り込んだもの・
 * まだ結び付いている予約で聞いたもの（聞いた後に消したものを含む）は返さない
 * @param groupIds まとめた人も含む、この顧客の ID。予約はどの ID を指していることもある
 */
export async function readHeardOnlyIn(
  tx: Tx,
  reservationId: string,
  { id, organization_id: organizationId }: guests,
  groupIds: readonly string[],
): Promise<string[]> {
  const ids = uuids(groupIds);
  // 離れた後に予約へ書いたアレルギーは、替えた先の人のもの
  const rows = await tx.$queryRaw<{ item: string }[]>`
    WITH changed AS (
      SELECT e.id, e.changes #> '{allergies,from}' AS was, e.changes #> '{allergies,to}' AS now
      FROM booking.reservation_events e
      WHERE e.reservation_id = ${reservationId}::uuid AND jsonb_exists(e.changes, 'allergies')
    ), departure AS (
      SELECT max(e.id) AS id FROM booking.reservation_events e
      WHERE e.reservation_id = ${reservationId}::uuid AND (e.changes #>> '{guestId,from}')::uuid = ANY(${ids})
    ), heard AS (
      SELECT COALESCE(
        (SELECT c.was FROM changed c, departure d WHERE c.id >= d.id ORDER BY c.id LIMIT 1),
        (SELECT to_jsonb(r.allergies) FROM booking.reservations r WHERE r.id = ${reservationId}::uuid)) AS items
      UNION ALL SELECT c.was FROM changed c, departure d WHERE c.id < d.id
      UNION ALL SELECT c.now FROM changed c, departure d WHERE c.id < d.id
    ), elsewhere AS (
      SELECT to_jsonb(r.allergies) AS items FROM booking.reservations r
      WHERE r.guest_id = ANY(${ids}) AND r.id <> ${reservationId}::uuid
      UNION ALL SELECT v.items FROM booking.reservations r
        JOIN booking.reservation_events e ON e.reservation_id = r.id AND jsonb_exists(e.changes, 'allergies')
        CROSS JOIN LATERAL (VALUES (e.changes #> '{allergies,from}'), (e.changes #> '{allergies,to}')) AS v(items)
      WHERE r.guest_id = ANY(${ids}) AND r.id <> ${reservationId}::uuid
    )
    SELECT a.item FROM booking.guests g CROSS JOIN LATERAL unnest(g.allergies) AS a(item)
    WHERE g.id = ${id}::uuid
      AND EXISTS (SELECT 1 FROM heard h WHERE jsonb_exists(h.items, a.item))
      AND NOT EXISTS (SELECT 1 FROM elsewhere x WHERE jsonb_exists(x.items, a.item))
      AND NOT EXISTS (SELECT 1 FROM booking.import_rows i
        WHERE i.target_id = ANY(${ids}) AND (i.record IS NULL OR jsonb_exists(i.record -> 'allergies', a.item)))
      AND NOT EXISTS (SELECT 1 FROM business.audit_logs l
        WHERE l.organization_id = ${organizationId}::uuid AND l.created_at >= g.created_at - interval '1 hour'
          AND l.target_type = 'guest'
          AND ((l.action = 'guest.updated' AND l.target_id = ANY(${[...groupIds]}::text[])
              AND jsonb_exists(l.detail -> 'fields', 'allergies'))
            OR (l.action = 'guest.created' AND l.target_id = g.id::text
              AND COALESCE(jsonb_exists(l.detail -> ${FILLED}::text, 'allergies'), true))))`;
  return rows.map((row) => row.item);
}

const CONTACT_COLUMNS = ['phone_e164', 'email'] as const;
export type ContactColumn = (typeof CONTACT_COLUMNS)[number];

/**
 * #2405 顧客の連絡先のうち、この予約だけから自動で加えたもの。店舗が登録・編集したもの、取り込んだもの、
 * ほかの予約とキャンセル待ちにあるもの、登録した人を記録で確かめられない顧客のものは返さない
 * @param guest 調べる行。統合した顧客では、残した顧客と統合された顧客のそれぞれを渡す
 * @param groupIds まとめた人も含む、この顧客の ID
 * @param isLinked この予約が、いまこの顧客に結び付いているか。false なら、離れるまでの内容で判定する
 */
export async function readContactsOnlyFrom(
  tx: Tx,
  reservationId: string,
  guest: guests,
  groupIds: readonly string[],
  isLinked: boolean,
): Promise<ContactColumn[]> {
  const ids = uuids(groupIds);
  const { id, organization_id: organizationId } = guest;
  const isImported = await isImportedWith(tx, reservationId, id);
  const rows = await tx.$queryRaw<{ field: ContactColumn }[]>`
    WITH fields AS (
      SELECT * FROM (VALUES ('phone_e164', 'guestPhoneE164', 'phoneE164', lower(${guest.phone_e164}::text)),
        ('email', 'guestEmail', 'email', lower(${guest.email}::text))) AS f(field, key, item, value)
      WHERE f.value IS NOT NULL
    ), events AS (
      SELECT e.id, e.changes FROM booking.reservation_events e WHERE e.reservation_id = ${reservationId}::uuid
    ), departure AS (
      SELECT max(e.id) AS id FROM events e
      WHERE NOT ${isLinked} AND (e.changes #>> '{guestId,from}')::uuid = ANY(${ids})
    ), link AS (
      SELECT max(e.id) AS id FROM events e CROSS JOIN departure d
      WHERE COALESCE(e.changes #>> '{guestId,to}', e.changes #>> '{row,to,guestId}')::uuid = ANY(${ids})
        AND (d.id IS NULL OR e.id < d.id)
    ), changed AS (
      SELECT f.field, e.id, e.changes #>> ARRAY[f.key, 'from'] AS was, e.changes #>> ARRAY[f.key, 'to'] AS now
      FROM link l JOIN events e ON e.id > l.id JOIN fields f ON jsonb_exists(e.changes, f.key)
    ), heard AS (
      -- 結び付けたときの値。その後に一度も変わっていなければ、いまの値
      SELECT f.field, CASE WHEN c.id IS NOT NULL THEN c.was
        WHEN f.field = 'email' THEN r.guest_email::text ELSE r.guest_phone_e164 END AS value
      FROM fields f JOIN link l ON l.id IS NOT NULL
        JOIN booking.reservations r ON r.id = ${reservationId}::uuid
        LEFT JOIN LATERAL (SELECT c.id, c.was FROM changed c WHERE c.field = f.field ORDER BY c.id LIMIT 1) c ON true
      UNION ALL SELECT c.field, c.now FROM changed c CROSS JOIN departure d WHERE d.id IS NULL OR c.id < d.id
    ), elsewhere AS (
      SELECT r.guest_phone_e164 AS phone, r.guest_email::text AS email FROM booking.reservations r
      WHERE r.guest_id = ANY(${ids}) AND r.id <> ${reservationId}::uuid
      UNION ALL SELECT w.guest_phone_e164, w.guest_email::text FROM booking.waitlist w WHERE w.guest_id = ANY(${ids})
    ), imported AS (
      SELECT i.record FROM booking.import_rows i WHERE i.target_id = ANY(${ids})
    ), created AS (
      SELECT l.detail -> ${CONTACTS}::text AS contacts FROM business.audit_logs l JOIN booking.guests g ON g.id = ${id}::uuid
      WHERE l.organization_id = ${organizationId}::uuid AND l.created_at >= g.created_at - interval '1 hour'
        AND l.target_type = 'guest' AND l.target_id = g.id::text AND l.action = 'guest.created'
    )
    SELECT f.field FROM fields f JOIN booking.guests g ON g.id = ${id}::uuid
    WHERE EXISTS (SELECT 1 FROM heard h WHERE h.field = f.field AND lower(h.value) = f.value)
      AND NOT EXISTS (SELECT 1 FROM elsewhere x WHERE lower(CASE f.field WHEN 'email' THEN x.email ELSE x.phone END) = f.value)
      AND NOT EXISTS (SELECT 1 FROM imported i WHERE i.record IS NULL OR lower(i.record ->> f.item) = f.value)
      AND NOT EXISTS (SELECT 1 FROM created c WHERE COALESCE(jsonb_exists(c.contacts, f.item), true))
      AND NOT EXISTS (SELECT 1 FROM business.audit_logs l
        WHERE l.organization_id = ${organizationId}::uuid AND l.created_at >= g.created_at - interval '1 hour'
          AND l.target_type = 'guest' AND l.target_id = ANY(${[...groupIds]}::text[])
          AND l.action = 'guest.updated' AND jsonb_exists(l.detail -> 'fields', f.item))
      AND (EXISTS (SELECT 1 FROM imported) OR EXISTS (SELECT 1 FROM created)
        OR ${isAutoCreated(reservationId, organizationId, isImported)})`;
  return rows.map((row) => row.field);
}
