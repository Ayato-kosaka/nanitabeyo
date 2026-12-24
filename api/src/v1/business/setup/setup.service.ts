import { createHash, randomUUID } from 'node:crypto';
import { Injectable } from '@nestjs/common';
import type {
  agreementInput,
  AgreementDocument,
  AlertContact,
  AlertContactResult,
  setupReceptionInput,
  setupSeatsInput,
  setupStepInput,
  SetupStatus,
  TrialReservation,
} from '@shared/contracts/stores';
import { AGREEMENT_DOCUMENTS } from '@shared/domain/storeAgreements';
import {
  BUSINESS_TYPES,
  planFloor,
  RECEPTION_TEMPLATES,
  SETUP_STEPS,
  type SetupStep,
} from '@shared/domain/storeSetup';
import { receptionPeriodsOf } from '@shared/domain/storeHours';
import { toInstant } from '@shared/domain/serviceDate';
import type { z } from 'zod';
import {
  type ActorContext,
  AuditService,
  BusinessContextService,
  BusinessTransaction,
  conflict,
  notFound,
  type StoreContext,
  type Tx,
  unprocessable,
} from '../../../core/business';
import {
  hashVerificationCode,
  isSameText,
  newHumanCode,
  verificationCodeOf,
} from '../../../core/business/secrets';
import { LedgerWriter } from '../../../core/ledger';
import { ContactGateway } from '../stores/contact-gateway';
import { FloorService } from '../stores/floor.service';
import { HoursService } from '../stores/hours.service';
import { assignSlug } from '../stores/links.service';
import { PublishChecks } from '../stores/publish-checks';
import { ReceptionService } from '../stores/reception.service';
import { profileUserId } from '../stores/store-actor';
import { StorePublisher } from '../stores/store-publisher';
import { fromDateColumn } from '../stores/store-values';

type Steps = Partial<Record<SetupStep, 'done' | 'skipped'>> & {
  businessType?: SetupStatus['businessType'];
  trialReservationId?: string;
};
const CODE_MINUTES = 30;
/** 台帳で、試しの予約だと一目で分かる名前 */
const TRIAL_NAME = 'テストの予約';

/** #2194 はじめての設定。7 つの入力から、予約を受けられる状態まで */
@Injectable()
export class SetupService {
  constructor(
    private readonly transaction: BusinessTransaction,
    private readonly publisher: StorePublisher,
    private readonly checks: PublishChecks,
    private readonly hours: HoursService,
    private readonly floor: FloorService,
    private readonly reception: ReceptionService,
    private readonly gateway: ContactGateway,
    private readonly ledger: LedgerWriter,
    private readonly context: BusinessContextService,
    private readonly audit: AuditService,
  ) {}

  async read(store: StoreContext, actor: ActorContext): Promise<SetupStatus> {
    const { db } = this.transaction;
    const { storeId } = store;
    const row = await this.publisher.readStore(db, storeId);
    const [extra, publish, hours, tables, contacts] = await Promise.all([
      db.stores.findUniqueOrThrow({
        where: { id: storeId },
        select: {
          setup_steps: true,
          restaurants: { select: { name: true, address: true } },
          store_settings: { select: { web_enabled: true } },
        },
      }),
      this.checks.read(db, storeId),
      this.hours.readIn(db, storeId),
      db.tables.count({ where: { store_id: storeId, is_active: true } }),
      this.readContacts(db, store, actor),
    ]);
    const saved = (extra.setup_steps ?? {}) as Steps;
    const isOk = (check: string) =>
      publish.checks.some((item) => item.check === check && item.isOk);
    const isDone: Record<SetupStep, boolean> = {
      verify: isOk('verified'),
      agreement: isOk('agreement'),
      hours:
        hours.periods.length > 0 &&
        hours.week.some((slots) => slots.length > 0),
      seats: tables > 0,
      reception: saved.reception === 'done',
      contacts: isOk('alert_delivered'),
      trial: saved.trial === 'done',
    };
    const steps = SETUP_STEPS.map((step) => ({
      step,
      state: isDone[step]
        ? ('done' as const)
        : saved[step] === 'skipped'
          ? ('skipped' as const)
          : ('todo' as const),
    }));
    return {
      store: {
        id: storeId,
        name: row.displayName ?? extra.restaurants?.name ?? '',
        address: extra.restaurants?.address ?? null,
        isDemo: row.isDemo,
        hasRestaurant: row.restaurantId !== null,
      },
      steps,
      next: steps.find((item) => item.state === 'todo')?.step ?? null,
      publish: {
        isPublished:
          row.isVerified && (extra.store_settings?.web_enabled ?? false),
        canPublish: publish.canPublish,
        checks: publish.checks,
      },
      firstOpening: publish.firstOpening,
      contacts,
      trial: saved.trialReservationId
        ? await this.readTrial(db, storeId, saved.trialReservationId)
        : null,
      businessType:
        BUSINESS_TYPES.find((type) => type === saved.businessType) ?? null,
    };
  }

  async saveStep(
    store: StoreContext,
    { step, state }: z.output<typeof setupStepInput>,
  ): Promise<void> {
    await this.patchSteps(this.transaction.db, store.storeId, {
      [step]: state === 'todo' ? null : state,
    });
  }

  // ---- 約束 ----

  async readAgreements(store: StoreContext): Promise<AgreementDocument[]> {
    const rows = await this.transaction.db.agreements.findMany({
      where: { organization_id: store.organizationId },
    });
    return AGREEMENT_DOCUMENTS.map((document) => {
      const row = rows.find(
        (item) =>
          item.kind === document.kind && item.version === document.version,
      );
      return {
        ...document,
        agreedAt: row?.agreed_at.toISOString() ?? null,
        signerName: row?.signer_name ?? null,
      };
    });
  }

  async agree(
    store: StoreContext,
    actor: ActorContext,
    input: z.output<typeof agreementInput>,
  ): Promise<void> {
    const documents = input.documents.map(({ kind, version }) => {
      const found = AGREEMENT_DOCUMENTS.find(
        (item) => item.kind === kind && item.version === version,
      );
      // 開いている間に文が変わった。古い文への同意を残さない
      if (!found) throw conflict('EDITED_BY_OTHERS');
      return found;
    });
    const origin = this.context.origin();
    await this.transaction.run(async (tx) => {
      const { count } = await tx.agreements.createMany({
        data: documents.map((document) => ({
          organization_id: store.organizationId,
          kind: document.kind,
          version: document.version,
          text_sha256: createHash('sha256').update(document.body).digest('hex'),
          user_id: profileUserId(actor),
          signer_name: input.signerName,
          ip: origin?.ip ?? null,
          user_agent: origin?.userAgent ?? null,
        })),
        skipDuplicates: true,
      });
      if (count === 0) return;
      await this.audit.record(tx, {
        organizationId: store.organizationId,
        storeId: store.storeId,
        action: 'agreement.signed',
        targetType: 'organization',
        targetId: store.organizationId,
        detail: { documents: documents.map((d) => `${d.kind}@${d.version}`) },
      });
    });
  }

  // ---- 席と受け方 ----

  /** 席の数から、卓・組・配置図を作る。1 つでも卓がある店では、上書きせずに断る */
  async createSeats(
    store: StoreContext,
    counts: z.output<typeof setupSeatsInput>,
  ): Promise<void> {
    const { storeId } = store;
    const plan = planFloor(counts);
    const areaId = randomUUID();
    const typeIds = new Map(
      plan.seatTypes.map((type) => [type.kind, randomUUID()]),
    );
    const tableIds = new Map(
      plan.tables.map((table) => [table.name, randomUUID()]),
    );
    const seq = await this.transaction.run(async (tx) => {
      const changed = await this.ledger.noteStructureChange(
        tx,
        storeId,
        'table',
        storeId,
      );
      const before = await this.floor.readRows(tx, storeId);
      if (before.tables.length > 0) throw conflict('ALREADY_EXISTS');
      await this.floor.write(tx, storeId, before, {
        areas: [
          {
            id: areaId,
            name: 'フロア',
            width: plan.width,
            height: plan.height,
            decorations: [],
          },
        ],
        seatTypes: plan.seatTypes.map((type) => ({
          id: typeIds.get(type.kind)!,
          name: type.name,
          kind: type.kind,
          isWebVisible: true,
          isSmoking: false,
        })),
        tables: plan.tables.map(({ kind, ...table }) => ({
          ...table,
          id: tableIds.get(table.name)!,
          areaId,
          seatTypeId: typeIds.get(kind)!,
          earlyMinParty: null,
          isWebSellable: true,
          isActive: true,
          rotation: 0,
        })),
        groups: plan.groups.map((group) => ({
          id: randomUUID(),
          name: null,
          tableIds: group.tableNames.map((name) => tableIds.get(name)!),
          minParty: group.minParty,
          maxParty: group.maxParty,
        })),
      });
      await this.patchSteps(tx, storeId, { seats: 'done' });
      await this.audit.record(tx, {
        organizationId: store.organizationId,
        storeId,
        action: 'store.floor_created',
        targetType: 'store',
        targetId: storeId,
        detail: { tables: plan.tables.length },
      });
      return changed;
    });
    this.ledger.announce(storeId, seq);
  }

  async saveReception(
    store: StoreContext,
    input: z.output<typeof setupReceptionInput>,
  ): Promise<void> {
    const { storeId } = store;
    const template = RECEPTION_TEMPLATES[input.businessType];
    const seq = await this.transaction.run(async (tx) => {
      const changed = await this.ledger.noteStructureChange(
        tx,
        storeId,
        'table',
        storeId,
      );
      await this.reception.writeRules(tx, storeId, {
        defaultDurationMinutes: template.defaultDurationMinutes,
        turnoverMinutes: template.turnoverMinutes,
        webChangeDeadlineMinutes: template.webChangeDeadlineMinutes,
        durations: template.durations.map((rule) => ({
          ...rule,
          shortMinutes: null,
        })),
        webConfirmMode: input.webConfirmMode,
        webMinParty: 1,
        webMaxParty: input.webMaxParty,
        webLeadMinutes: input.webLeadMinutes,
      });
      // «何分前まで入れるか» も業態で違う。店が受付の時間を自分で直していたら触らない
      const hours = await this.hours.readIn(tx, storeId);
      if (hours.isReceptionSame) {
        await this.hours.replacePeriods(
          tx,
          storeId,
          receptionPeriodsOf(hours.week, template.lastEntryMinutesBefore).map(
            (period) => ({
              ...period,
              id: null,
              isWebOpen: true,
              startMinutes: [],
            }),
          ),
        );
      }
      await this.patchSteps(tx, storeId, {
        reception: 'done',
        businessType: input.businessType,
      });
      await this.audit.record(tx, {
        organizationId: store.organizationId,
        storeId,
        action: 'store.reception_changed',
        targetType: 'store',
        targetId: storeId,
        detail: {
          businessType: input.businessType,
          webMaxParty: input.webMaxParty,
        },
      });
      return changed;
    });
    this.ledger.announce(storeId, seq);
  }

  // ---- 知らせの届け先 ----

  /** ログインに使っているメールは、もう本人に届くと分かっている。別のアドレスは番号で確かめる */
  async addContact(
    store: StoreContext,
    actor: ActorContext,
    email: string,
  ): Promise<AlertContactResult> {
    const contact = await this.transaction.run(async (tx) => {
      const member = await this.memberOf(tx, actor);
      const isMine =
        !!member?.email && member.email.toLowerCase() === email.toLowerCase();
      const owner = isMine ? { member_id: member.id } : { email };
      const scope = {
        organization_id: store.organizationId,
        store_id: store.storeId,
      };
      // 2 回続けて押しても、同じ届け先が 1 件になるように順番に並べる
      await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtextextended('alert-contacts:' || ${store.storeId}, 0))`;
      const existing = await tx.alert_recipients.findFirst({
        where: { ...scope, ...owner },
        select: { id: true, verified_at: true },
      });
      const id = existing?.id ?? randomUUID();
      const isVerified = isMine || existing?.verified_at != null;
      const data = {
        stopped_at: null,
        stop_reason: null,
        ...(isVerified
          ? { verified_at: existing?.verified_at ?? new Date() }
          : {
              verify_token_hash: hashVerificationCode(
                id,
                verificationCodeOf(id),
              ),
              // 番号の期限はこの時刻から数える
              created_at: new Date(),
            }),
      };
      if (existing) {
        await tx.alert_recipients.update({
          where: { id },
          data,
          select: { id: true },
        });
      } else {
        await tx.alert_recipients.create({
          data: {
            id,
            ...scope,
            ...owner,
            ...data,
            created_by: profileUserId(actor),
          },
          select: { id: true },
        });
      }
      await this.audit.record(tx, {
        organizationId: store.organizationId,
        storeId: store.storeId,
        action: 'store.alert_contact_added',
        targetType: 'alert_recipient',
        targetId: id,
      });
      return { id, email, isVerified, isMine };
    });
    if (contact.isVerified) return { contact, mockCode: null };
    const code = verificationCodeOf(contact.id);
    await this.gateway.mailCode(email, code);
    return { contact, mockCode: this.gateway.isMock ? code : null };
  }

  async confirmContact(
    store: StoreContext,
    id: string,
    code: string,
  ): Promise<void> {
    await this.transaction.run(async (tx) => {
      const row = await tx.alert_recipients.findFirst({
        where: { id, store_id: store.storeId, verified_at: null },
        select: { verify_token_hash: true, created_at: true },
      });
      if (!row?.verify_token_hash) throw notFound('REFERENCE_NOT_FOUND');
      if (row.created_at < new Date(Date.now() - CODE_MINUTES * 60_000)) {
        throw unprocessable('VERIFICATION_CODE_EXPIRED');
      }
      if (!isSameText(row.verify_token_hash, hashVerificationCode(id, code))) {
        throw unprocessable('VERIFICATION_CODE_WRONG');
      }
      await tx.alert_recipients.update({
        where: { id },
        data: { verified_at: new Date(), verify_token_hash: null },
        select: { id: true },
      });
      await this.audit.record(tx, {
        organizationId: store.organizationId,
        storeId: store.storeId,
        action: 'store.alert_contact_verified',
        targetType: 'alert_recipient',
        targetId: id,
      });
    });
  }

  async removeContact(store: StoreContext, id: string): Promise<void> {
    await this.transaction.run(async (tx) => {
      const { count } = await tx.alert_recipients.updateMany({
        where: { id, store_id: store.storeId, stopped_at: null },
        data: { stopped_at: new Date(), stop_reason: 'removed' },
      });
      if (count === 0) return;
      await this.audit.record(tx, {
        organizationId: store.organizationId,
        storeId: store.storeId,
        action: 'store.alert_contact_removed',
        targetType: 'alert_recipient',
        targetId: id,
      });
    });
  }

  // ---- 試しの 1 件と公開 ----

  /** 最初に受けられる時刻へ、本物の道筋で 1 件入れる。台帳に出ることを自分の目で見てもらう */
  async createTrial(store: StoreContext): Promise<TrialReservation> {
    const { db } = this.transaction;
    const { storeId } = store;
    const { firstOpening } = await this.checks.read(db, storeId);
    if (!firstOpening) {
      throw conflict('NOT_READY_TO_PUBLISH', undefined, {
        missing: ['open_slots'],
      });
    }
    const id = randomUUID();
    const { serviceDate, minute } = firstOpening;
    const result = await this.ledger.write({
      storeId,
      mutationId: randomUUID(),
      serviceDate,
      channel: 'staff',
      command: {
        type: 'reservation.create',
        id,
        code: newHumanCode(8),
        source: 'staff',
        startMs: toInstant(serviceDate, minute, store.timezone).getTime(),
        partySize: 2,
        details: { guestName: TRIAL_NAME },
      },
    });
    if (result.seq === null) {
      throw conflict('TRY_AGAIN', undefined, { reason: result.code });
    }
    await this.patchSteps(db, storeId, {
      trial: 'done',
      trialReservationId: id,
    });
    const trial = await this.readTrial(db, storeId, id);
    if (!trial) throw new Error('TRIAL_RESERVATION_MISSING');
    return trial;
  }

  async removeTrial(store: StoreContext): Promise<void> {
    const { db } = this.transaction;
    const { setup_steps: steps } = await db.stores.findUniqueOrThrow({
      where: { id: store.storeId },
      select: { setup_steps: true },
    });
    const id = (steps as Steps | null)?.trialReservationId;
    if (!id) return;
    const trial = await this.readTrial(db, store.storeId, id);
    if (trial) {
      await this.ledger.write({
        storeId: store.storeId,
        mutationId: randomUUID(),
        serviceDate: trial.serviceDate,
        channel: 'staff',
        command: { type: 'reservation.action', id, action: 'delete' },
      });
    }
    await this.patchSteps(db, store.storeId, { trialReservationId: null });
  }

  /** 店のページとネット受付を同時に開く。片方だけだと «ページはあるのに予約できない» 店になる */
  async publish(store: StoreContext): Promise<void> {
    const { storeId } = store;
    const seq = await this.transaction.run(
      async (tx) => {
        const changed = await this.ledger.noteStructureChange(
          tx,
          storeId,
          'table',
          storeId,
        );
        await this.checks.assertReady(tx, storeId);
        await this.reception.writeRules(tx, storeId, { webEnabled: true });
        await tx.restaurant_profiles.updateMany({
          where: {
            restaurant_id: store.restaurantId ?? undefined,
            owner_store_id: storeId,
          },
          data: { is_published: true },
        });
        await tx.stores.update({
          where: { id: storeId },
          data: { setup_completed_at: new Date(), updated_at: new Date() },
          select: { id: true },
        });
        await assignSlug(tx, storeId);
        await this.publisher.notifyChannels(tx, storeId);
        await this.audit.record(tx, {
          organizationId: store.organizationId,
          storeId,
          action: 'store.published',
          targetType: 'store',
          targetId: storeId,
        });
        return changed;
      },
      { timeoutMs: 10_000 },
    );
    this.ledger.announce(storeId, seq);
  }

  // ---- 内側 ----

  /** 1 つずつ書き換える。2 人が別の段を同時に進めても、片方が消えない */
  private async patchSteps(
    tx: Tx,
    storeId: string,
    patch: Record<string, string | null>,
  ): Promise<void> {
    await tx.$executeRaw`
      UPDATE business.stores
      SET setup_steps = jsonb_strip_nulls(COALESCE(setup_steps, '{}'::jsonb) || ${JSON.stringify(patch)}::jsonb),
        updated_at = now()
      WHERE id = ${storeId}::uuid`;
  }

  private async memberOf(tx: Tx, actor: ActorContext) {
    if (actor.kind !== 'member') return null;
    return tx.members.findUnique({
      where: { id: actor.memberId },
      select: { id: true, email: true },
    });
  }

  private async readContacts(
    tx: Tx,
    store: StoreContext,
    actor: ActorContext,
  ): Promise<AlertContact[]> {
    const rows = await tx.alert_recipients.findMany({
      where: {
        organization_id: store.organizationId,
        OR: [{ store_id: store.storeId }, { store_id: null }],
        stopped_at: null,
      },
      orderBy: [{ created_at: 'asc' }, { id: 'asc' }],
      select: {
        id: true,
        email: true,
        verified_at: true,
        member_id: true,
        members: { select: { email: true } },
      },
    });
    return rows.map((row) => ({
      id: row.id,
      email: row.email ?? row.members?.email ?? '',
      isVerified: row.verified_at !== null,
      isMine: actor.kind === 'member' && row.member_id === actor.memberId,
    }));
  }

  private async readTrial(
    tx: Tx,
    storeId: string,
    id: string,
  ): Promise<TrialReservation | null> {
    const row = await tx.reservations.findFirst({
      where: {
        id,
        store_id: storeId,
        status: { notIn: ['deleted', 'cancelled'] },
      },
      select: {
        id: true,
        service_date: true,
        start_at: true,
        party_size: true,
        reservation_tables: { select: { tables: { select: { name: true } } } },
      },
    });
    return (
      row && {
        id: row.id,
        serviceDate: fromDateColumn(row.service_date),
        startMs: row.start_at.getTime(),
        partySize: row.party_size,
        tableNames: row.reservation_tables.map((seat) => seat.tables.name),
      }
    );
  }
}
