import type { OpsReportReason } from '@shared/contracts/ops';
import { REPORT_ANSWER_DAYS } from '@shared/contracts/voices';
import { Prisma, type PrismaClient } from '../../../../../shared/prisma/client';

/** 店舗が「誤りではない」と回答した後、同じ項目の報告を、直ちに運営にも渡す日数 */
const DISPUTED_DAYS = 90;

/**
 * #2377 未処理の誤り報告（`report`）を、運営が対応する理由。店舗の対応を待つ間は NULL。
 *
 * 【設計】
 * - 契約店舗は、店舗マスターの現在の運営者で判定する。契約の前に届いた報告は、担当が空欄のままでも、店舗が回答できるため。
 *   チケットを作成済みの報告は、店舗へ渡さないため、契約の後も運営が対応する。
 * - 閉店した店舗は回答できないため、期限を待たない。
 * - チケットの作成（scripts/restaurant-reports）も同じ条件を使う。言語が違うため、2 つの結果が同じであることを、
 *   結合試験（store-reports）で確かめる。
 */
const REASON = Prisma.sql`CASE
  WHEN report.store_id IS NULL AND (report.github_issue_number IS NOT NULL OR NOT EXISTS (
    SELECT 1 FROM business.stores operator WHERE operator.restaurant_id = report.restaurant_id
      AND operator.verification_status = 'verified' AND operator.status <> 'closed')) THEN 'no_store'
  WHEN report.store_answer = 'accepted' THEN 'store_accepted'
  WHEN EXISTS (SELECT 1 FROM restaurant_reports before
    WHERE before.restaurant_id = report.restaurant_id AND before.field = report.field AND before.id <> report.id
      AND before.store_answer = 'disputed' AND before.store_answered_at <= report.created_at
      AND before.store_answered_at > report.created_at - make_interval(days => ${DISPUTED_DAYS})) THEN 'reported_again'
  WHEN EXISTS (SELECT 1 FROM business.stores asked
    WHERE asked.id = report.store_id AND asked.status = 'closed') THEN 'store_closed'
  WHEN report.created_at < now() - make_interval(days => ${REPORT_ANSWER_DAYS}) THEN 'no_answer' END`;

/** 運営が対応する報告を、古い順に返す */
export const findOperatorReports = (
  db: Pick<PrismaClient, '$queryRaw'>,
  limit: number,
): Promise<{ id: string; reason: OpsReportReason }[]> =>
  db.$queryRaw`
    SELECT id, reason FROM (
      SELECT report.id, report.created_at, ${REASON} AS reason
      FROM restaurant_reports report WHERE report.status = 'pending') waiting
    WHERE reason IS NOT NULL ORDER BY created_at, id LIMIT ${limit}`;
