import { randomUUID } from 'node:crypto';
import { Injectable } from '@nestjs/common';
import type {
  ChangeRequestKind,
  VerificationMethod,
  VerificationRequest,
  VerificationState,
} from '@shared/contracts/stores';
import type { Prisma } from '../../../../../shared/prisma/client';
import type { Request } from 'express';
import {
  type ActorContext,
  AuditService,
  BusinessTransaction,
  conflict,
  notFound,
  type StoreContext,
  tooManyRequests,
  type Tx,
  unprocessable,
} from '../../../core/business';
import {
  hashVerificationCode,
  isSameText,
  verificationCodeOf,
} from '../../../core/business/secrets';
import { env } from '../../../core/config/env';
import { SafeFetchService } from '../../../core/safe-fetch/safe-fetch.service';
import { ContactGateway } from './contact-gateway';
import { DocumentFiles } from './document-files';
import { OwnershipService } from './ownership.service';
import { profileUserId } from './store-actor';
import { StorePublisher, type StoreRow } from './store-publisher';
import { toE164 } from './store-values';

const CODE_MINUTES = 10;
const MAX_ATTEMPTS = 5;
/** 5 回まちがえたら 1 時間止める。1 店 1 日 3 回・1 人 1 日 5 店まで（他人の店へ電話をかけ続けさせない） */
const BLOCK_MINUTES = 60;
const REQUESTS_PER_DAY = 3;
const STORES_PER_USER_PER_DAY = 5;
const DAY_MS = 86_400_000;
const DOCUMENT_DAYS = 30;
/** 電話をかけてよい時間（店の時刻）。模擬のあいだは見ない */
const CALL_FROM_MINUTE = 9 * 60;
const CALL_UNTIL_MINUTE = 22 * 60;

/**
 * 番号と住所を信じてよい出どころ。一般の利用者が入れた値（user）と、店が自分で入れた値（owner）は、
 * 名乗り出た本人が入れた番号かもしれないので使わない。
 */
const TRUSTED_SOURCES = [
  'official_site',
  'food_permit',
  'overture',
  'osm',
  'ifas',
];
const MOBILE = /^\+81[789]0/;

type Evidence = {
  phoneTail?: string;
  codePassed?: boolean;
  mark?: string;
  websiteUrl?: string;
};
type Contacts = { phone: string | null; website: string | null };
type Row = Prisma.store_verificationsGetPayload<object>;

/** #2194 «この店の人» だと確かめる。電話・SMS・公式サイト・書類の 4 つの道 */
@Injectable()
export class VerificationService {
  constructor(
    private readonly transaction: BusinessTransaction,
    private readonly publisher: StorePublisher,
    private readonly ownership: OwnershipService,
    private readonly gateway: ContactGateway,
    private readonly documents: DocumentFiles,
    private readonly safeFetch: SafeFetchService,
    private readonly audit: AuditService,
  ) {}

  async read(store: StoreContext): Promise<VerificationState> {
    const { db } = this.transaction;
    const row = await this.publisher.readStore(db, store.storeId);
    const [state, contacts, latest, used, dispute, request] = await Promise.all(
      [
        db.stores.findUniqueOrThrow({
          where: { id: store.storeId },
          select: { verification_status: true, verified_at: true },
        }),
        this.trustedContacts(db, row),
        db.store_verifications.findFirst({
          where: { store_id: store.storeId },
          orderBy: { created_at: 'desc' },
        }),
        this.countCodeRequests(db, store.storeId),
        db.store_ownership_disputes.findFirst({
          where: {
            OR: [
              { claimant_store_id: store.storeId },
              { current_store_id: store.storeId, status: 'open' },
            ],
          },
          orderBy: { created_at: 'desc' },
        }),
        db.store_change_requests.findFirst({
          where: {
            store_id: store.storeId,
            kind: 'new_restaurant' satisfies ChangeRequestKind,
          },
          orderBy: { created_at: 'desc' },
        }),
      ],
    );
    const codeRequestsLeft = Math.max(0, REQUESTS_PER_DAY - used);
    // 後から申請した会社は、申請の時に出した書類がそのまま判断の材料になる。
    // 現在の登録者は、登録した時の書類ではなく、この申請に対して出した書類だけを数える
    const document =
      dispute &&
      (await db.store_verifications.findFirst({
        where: {
          store_id: store.storeId,
          method: 'document',
          status: { not: 'rejected' },
          ...(dispute.current_store_id === store.storeId && {
            created_at: { gt: dispute.created_at },
          }),
        },
        orderBy: { created_at: 'desc' },
        select: { created_at: true },
      }));
    return {
      status: state.verification_status as VerificationState['status'],
      verifiedAt: state.verified_at?.toISOString() ?? null,
      methods: methodsOf(row, contacts, codeRequestsLeft, this.gateway.isMock),
      current:
        latest && !row.isVerified
          ? toRequest(latest, this.gateway.isMock)
          : null,
      codeRequestsLeft,
      dispute: dispute && {
        side:
          dispute.claimant_store_id === store.storeId ? 'claimant' : 'current',
        status: dispute.status as 'open' | 'kept' | 'moved' | 'withdrawn',
        respondBy: dispute.respond_by.toISOString(),
        documentSentAt: document?.created_at.toISOString() ?? null,
      },
      newRestaurant:
        request && request.status !== 'withdrawn'
          ? {
              status: request.status as 'pending' | 'approved' | 'rejected',
              name: String((request.after as { name?: string }).name ?? ''),
              rejectCode: request.reject_code,
            }
          : null,
    };
  }

  async start(
    store: StoreContext,
    actor: ActorContext,
    method: Exclude<VerificationMethod, 'document'>,
  ): Promise<void> {
    const id = randomUUID();
    const userId = profileUserId(actor);
    const code = verificationCodeOf(id);
    const target = await this.transaction.run(async (tx) => {
      await lockStoreVerification(tx, store.storeId);
      const row = await this.publisher.readStore(tx, store.storeId);
      if (row.isVerified) throw conflict('STORE_ALREADY_VERIFIED');
      const contacts = await this.trustedContacts(tx, row);
      const used = await this.countCodeRequests(tx, store.storeId);
      const option = methodsOf(
        row,
        contacts,
        REQUESTS_PER_DAY - used,
        this.gateway.isMock,
      ).find((item) => item.method === method);
      if (option?.reason === 'limit_reached') {
        throw tooManyRequests('TOO_MANY_REQUESTS');
      }
      if (!option?.isAvailable) {
        throw unprocessable('VERIFICATION_METHOD_UNAVAILABLE', undefined, {
          reason: option?.reason ?? null,
        });
      }
      const isCode = method !== 'website';
      if (isCode) await this.assertMayCall(tx, store, userId);
      await this.closePending(tx, store.storeId);
      const evidence: Evidence = isCode
        ? { phoneTail: contacts.phone!.slice(-4) }
        : {
            mark: hashVerificationCode(id, 'website').slice(0, 32),
            websiteUrl: contacts.website!,
          };
      await tx.store_verifications.create({
        data: {
          id,
          store_id: store.storeId,
          method,
          code_hash: isCode ? hashVerificationCode(id, code) : null,
          code_expires_at: isCode
            ? new Date(Date.now() + CODE_MINUTES * 60_000)
            : null,
          evidence,
          requested_by: userId,
        },
        select: { id: true },
      });
      await this.markPending(tx, store, method);
      return contacts;
    });
    // 外への電話は、行が確定してから。先にかけると、保存に失敗した番号が読み上げられる
    if (method === 'phone_call') {
      await this.gateway.callCode(target.phone!, code);
    } else if (method === 'sms') {
      await this.gateway.textCode(target.phone!, code);
    }
  }

  async confirmCode(
    store: StoreContext,
    actor: ActorContext,
    id: string,
    code: string,
  ): Promise<void> {
    // 数えるのを先に確定させる。照合と同じトランザクションにすると、同時に 100 通り試せる
    const [counted] = await this.transaction.db.$queryRaw<
      { attempts: number; code_hash: string }[]
    >`
      UPDATE business.store_verifications SET attempts = attempts + 1, updated_at = now()
      WHERE id = ${id}::uuid AND store_id = ${store.storeId}::uuid AND status = 'pending'
        AND code_hash IS NOT NULL AND attempts < ${MAX_ATTEMPTS} AND code_expires_at > now()
      RETURNING attempts, code_hash`;
    if (!counted) throw unprocessable('VERIFICATION_CODE_EXPIRED');
    if (!isSameText(counted.code_hash, hashVerificationCode(id, code))) {
      throw unprocessable('VERIFICATION_CODE_WRONG', undefined, {
        attemptsLeft: MAX_ATTEMPTS - counted.attempts,
      });
    }
    await this.pass(store, actor, id);
  }

  /** 公式サイトの <head> に確認用コードがあるかを確かめる */
  async checkWebsite(
    store: StoreContext,
    actor: ActorContext,
    id: string,
  ): Promise<void> {
    const row = await this.transaction.db.store_verifications.findFirst({
      where: {
        id,
        store_id: store.storeId,
        method: 'website',
        status: 'pending',
      },
      select: { evidence: true },
    });
    if (!row) throw notFound('NOT_FOUND');
    const { mark, websiteUrl } = row.evidence as Evidence;
    if (!mark || !websiteUrl) throw notFound('NOT_FOUND');
    const html = await this.safeFetch
      .fetchUntrustedHtml(websiteUrl, {
        apiName: 'StoreWebsite',
        functionName: 'checkWebsite',
        maxResponseBytes: 1024 * 1024,
        allowHop: (url) =>
          isSameSite(url.hostname, new URL(websiteUrl).hostname),
      })
      .catch(() => null);
    if (html === null) {
      throw unprocessable('WEBSITE_MARK_NOT_FOUND', undefined, {
        reason: 'unreachable',
      });
    }
    if (!hasMark(html, mark)) {
      throw unprocessable('WEBSITE_MARK_NOT_FOUND', undefined, {
        reason: 'no_mark',
      });
    }
    await this.pass(store, actor, id);
  }

  /**
   * 営業許可証などの写し。運営が見て決める。確認済みの店舗が提出できるのは、別の会社から登録の申請が出ている間だけ。
   * その書類は «登録者の重複» の判断材料なので、確認済みの状態は変えない。
   */
  async addDocument(
    store: StoreContext,
    actor: ActorContext,
    request: Request,
  ): Promise<void> {
    const { db } = this.transaction;
    const row = await this.publisher.readStore(db, store.storeId);
    if (
      row.isVerified &&
      !(await this.ownership.openDisputeOf(db, store.storeId))
    ) {
      throw conflict('STORE_ALREADY_VERIFIED');
    }
    if (row.isDemo) {
      throw unprocessable('VERIFICATION_METHOD_UNAVAILABLE');
    }
    const today = await db.store_verifications.count({
      where: {
        store_id: store.storeId,
        method: 'document',
        created_at: { gt: new Date(Date.now() - DAY_MS) },
      },
    });
    if (today >= 5) throw tooManyRequests('TOO_MANY_REQUESTS');
    const path = await this.documents.take(store.storeId, request);
    await this.transaction.run(async (tx) => {
      await lockStoreVerification(tx, store.storeId);
      await this.closePending(tx, store.storeId);
      await tx.store_verifications.create({
        data: {
          id: randomUUID(),
          store_id: store.storeId,
          method: 'document',
          document_path: path,
          purge_after: new Date(Date.now() + DOCUMENT_DAYS * DAY_MS),
          requested_by: profileUserId(actor),
        },
        select: { id: true },
      });
      await this.markPending(tx, store, 'document');
    });
  }

  /** 保存期限を過ぎた書類を削除する。削除できなかった書類は «削除済み» にせず、次の回にやり直す */
  async purgeDocuments(): Promise<number> {
    const { db } = this.transaction;
    const rows = await db.store_verifications.findMany({
      where: { purge_after: { lt: new Date() }, purged_at: null },
      select: { id: true, document_path: true },
      orderBy: { purge_after: 'asc' },
      take: 200,
    });
    let purged = 0;
    for (const row of rows) {
      if (
        row.document_path &&
        !(await this.documents.remove(row.document_path))
      ) {
        continue;
      }
      await db.store_verifications.update({
        where: { id: row.id },
        data: { purged_at: new Date(), document_path: null },
        select: { id: true },
      });
      purged += 1;
    }
    return purged;
  }

  private async pass(
    store: StoreContext,
    actor: ActorContext,
    id: string,
  ): Promise<void> {
    await this.transaction.run(async (tx) => {
      const { count } = await tx.store_verifications.updateMany({
        where: { id, store_id: store.storeId, status: 'pending' },
        data: { updated_at: new Date() },
      });
      if (count === 0) throw conflict('VERIFICATION_NOT_PENDING');
      const row = await tx.store_verifications.findUniqueOrThrow({
        where: { id },
        select: { method: true, evidence: true },
      });
      const evidence = { ...(row.evidence as Evidence), codePassed: true };
      // 番号を画面に出しているあいだは、合っていても電話に出た証拠にならない。本番では運営が確かめる
      const needsReview =
        row.method !== 'website' &&
        this.gateway.isMock &&
        env.API_NODE_ENV === 'production';
      await tx.store_verifications.update({
        where: { id },
        data: {
          evidence,
          code_hash: null,
          code_expires_at: null,
          ...(needsReview
            ? {}
            : { status: 'approved', reviewed_at: new Date() }),
        },
        select: { id: true },
      });
      if (needsReview) return;
      await this.ownership.grant(tx, store.storeId, {
        method: row.method,
        actor,
        userId: profileUserId(actor),
      });
    });
  }

  /** この申請より前から、第三者の出どころにあった番号とサイトだけを返す */
  private async trustedContacts(tx: Tx, store: StoreRow): Promise<Contacts> {
    if (!store.restaurantId) return { phone: null, website: null };
    const { created_at: since } = await tx.stores.findUniqueOrThrow({
      where: { id: store.id },
      select: { created_at: true },
    });
    const links = (await this.publisher.readLinks(tx, store))
      .filter(
        (link) =>
          !link.isHidden &&
          link.fetchedAt < since &&
          TRUSTED_SOURCES.includes(link.source),
      )
      .sort(
        (a, b) =>
          TRUSTED_SOURCES.indexOf(a.source) - TRUSTED_SOURCES.indexOf(b.source),
      );
    const phones = links
      .filter((link) => link.kind === 'phone')
      .map((link) => toE164(link.value))
      .filter((phone) => phone?.startsWith('+81'));
    const website = links.find(
      (link) => link.kind === 'website' && link.value.startsWith('https://'),
    );
    return { phone: phones[0] ?? null, website: website?.value ?? null };
  }

  private async assertMayCall(
    tx: Tx,
    store: StoreContext,
    userId: string,
  ): Promise<void> {
    if (!this.gateway.isMock) {
      const [{ minute }] = await tx.$queryRaw<{ minute: number }[]>`
        SELECT (EXTRACT(HOUR FROM now() AT TIME ZONE ${store.timezone}) * 60
          + EXTRACT(MINUTE FROM now() AT TIME ZONE ${store.timezone}))::int AS minute`;
      if (minute < CALL_FROM_MINUTE || minute >= CALL_UNTIL_MINUTE) {
        throw unprocessable('OUTSIDE_CALL_HOURS');
      }
    }
    const blocked = await tx.store_verifications.findFirst({
      where: {
        store_id: store.storeId,
        attempts: { gte: MAX_ATTEMPTS },
        updated_at: { gt: new Date(Date.now() - BLOCK_MINUTES * 60_000) },
      },
      select: { updated_at: true },
    });
    if (blocked) {
      const until = blocked.updated_at.getTime() + BLOCK_MINUTES * 60_000;
      throw tooManyRequests('TOO_MANY_REQUESTS', undefined, {
        retryAfterSeconds: Math.ceil((until - Date.now()) / 1000),
      });
    }
    const stores = await tx.store_verifications.findMany({
      where: {
        requested_by: userId,
        method: { in: ['phone_call', 'sms'] },
        created_at: { gt: new Date(Date.now() - DAY_MS) },
        store_id: { not: store.storeId },
      },
      distinct: ['store_id'],
      select: { store_id: true },
    });
    if (stores.length >= STORES_PER_USER_PER_DAY) {
      throw tooManyRequests('TOO_MANY_REQUESTS');
    }
  }

  private countCodeRequests(tx: Tx, storeId: string): Promise<number> {
    return tx.store_verifications.count({
      where: {
        store_id: storeId,
        method: { in: ['phone_call', 'sms'] },
        created_at: { gt: new Date(Date.now() - DAY_MS) },
      },
    });
  }

  /** 進めている確かめは 1 つだけ。新しく始めたら、前のものは使えなくする */
  private async closePending(tx: Tx, storeId: string): Promise<void> {
    await tx.store_verifications.updateMany({
      where: { store_id: storeId, status: 'pending' },
      data: {
        status: 'expired',
        code_hash: null,
        code_expires_at: null,
        updated_at: new Date(),
      },
    });
  }

  private async markPending(
    tx: Tx,
    store: StoreContext,
    method: string,
  ): Promise<void> {
    await tx.stores.updateMany({
      where: { id: store.storeId, verification_status: { not: 'verified' } },
      data: { verification_status: 'pending', updated_at: new Date() },
    });
    await this.audit.record(tx, {
      organizationId: store.organizationId,
      storeId: store.storeId,
      action: 'store.verification_requested',
      targetType: 'store',
      targetId: store.storeId,
      detail: { method },
    });
  }
}

async function lockStoreVerification(tx: Tx, storeId: string): Promise<void> {
  await tx.$queryRaw`SELECT 1 FROM business.stores WHERE id = ${storeId}::uuid FOR UPDATE`;
}

function methodsOf(
  store: StoreRow,
  contacts: Contacts,
  codeRequestsLeft: number,
  isMock: boolean,
): VerificationState['methods'] {
  const phoneTail = contacts.phone?.slice(-4) ?? null;
  const isMobile = MOBILE.test(contacts.phone ?? '');
  const option = (
    method: VerificationMethod,
    reason: VerificationState['methods'][number]['reason'],
  ) => ({
    method,
    isAvailable: reason === null,
    reason,
    phoneTail: method === 'phone_call' || method === 'sms' ? phoneTail : null,
    websiteUrl: method === 'website' ? contacts.website : null,
    isMock: isMock && (method === 'phone_call' || method === 'sms'),
  });
  const noRestaurant =
    store.isDemo || !store.restaurantId ? ('no_restaurant' as const) : null;
  const phoneReason =
    noRestaurant ??
    (!contacts.phone
      ? 'no_phone'
      : codeRequestsLeft <= 0
        ? 'limit_reached'
        : null);
  return [
    option('phone_call', phoneReason ?? (isMobile ? 'is_mobile' : null)),
    option('sms', phoneReason ?? (isMobile ? null : 'not_mobile')),
    option('website', noRestaurant ?? (contacts.website ? null : 'no_website')),
    // 店舗マスターにまだ無い店でも、書類だけは先に出せる
    option('document', store.isDemo ? 'no_restaurant' : null),
  ];
}

function toRequest(row: Row, isMock: boolean): VerificationRequest {
  const evidence = row.evidence as Evidence;
  const isCode = row.method === 'phone_call' || row.method === 'sms';
  const isOver =
    row.attempts >= MAX_ATTEMPTS ||
    (row.code_expires_at !== null && row.code_expires_at < new Date());
  const status = ((): VerificationRequest['status'] => {
    if (row.status !== 'pending') {
      return row.status as 'approved' | 'rejected' | 'expired';
    }
    if (isCode && !evidence.codePassed) {
      return isOver ? 'expired' : 'waiting_code';
    }
    return row.method === 'website' ? 'waiting_code' : 'in_review';
  })();
  return {
    id: row.id,
    method: row.method as VerificationMethod,
    status,
    createdAt: row.created_at.toISOString(),
    codeExpiresAt: row.code_expires_at?.toISOString() ?? null,
    attemptsLeft:
      status === 'waiting_code' && isCode
        ? Math.max(0, MAX_ATTEMPTS - row.attempts)
        : null,
    rejectCode: row.reject_code,
    websiteMark: evidence.mark ?? null,
    websiteUrl: evidence.websiteUrl ?? null,
    mockCode:
      status === 'waiting_code' && isCode && isMock
        ? verificationCodeOf(row.id)
        : null,
  };
}

/** 転送は同じサイトの中だけ（www の有無は同じとみなす）。失効した住所が別の業者へ飛ばすことがある */
const isSameSite = (a: string, b: string) =>
  a.replace(/^www\./, '') === b.replace(/^www\./, '');

/**
 * 確認用コードは <head> の meta だけで認める。本文も見ると、口コミの欄があるサイトで、
 * 店の関係者でない人がコードを書き込めてしまう。
 */
export function hasMark(html: string, mark: string): boolean {
  const head = html.split(/<\/head\s*>|<body[\s>]/i)[0];
  return [...head.matchAll(/<meta\b[^>]*>/gi)].some(
    ([tag]) =>
      /\bname\s*=\s*["']?nanitabeyo-store["'\s>]/i.test(tag) &&
      tag.includes(mark),
  );
}
