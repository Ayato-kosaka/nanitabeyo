import { Injectable } from '@nestjs/common';
import type {
  CreateHandoverInput,
  HandoverNote,
  HandoverNotes,
  UpdateHandoverInput,
} from '@shared/contracts/booking';
import { Prisma } from '../../../../../shared/prisma/client';
import {
  type ActorContext,
  badRequest,
  BusinessTransaction,
  notFound,
  type StoreContext,
  toEventActor,
  type Tx,
} from '../../../core/business';
import { LedgerRepository, LedgerWriter } from '../../../core/ledger';

const WITH_READS = {
  handover_note_reads: { orderBy: { read_at: 'asc' } },
} satisfies Prisma.handover_notesInclude;
type Row = Prisma.handover_notesGetPayload<{ include: typeof WITH_READS }>;

const toDate = (date: string) => new Date(date);
const isoDate = (date: Date) => date.toISOString().slice(0, 10);

/** #2194 スタッフどうしの申し送り。消すと戻せないので、誰がいつ書いたかは消えるまで見せる */
@Injectable()
export class HandoverNotesService {
  constructor(
    private readonly transaction: BusinessTransaction,
    private readonly ledger: LedgerRepository,
    private readonly writer: LedgerWriter,
  ) {}

  async list(
    store: StoreContext,
    actor: ActorContext,
    date: string,
  ): Promise<HandoverNotes> {
    const day = toDate(date);
    const rows = await this.transaction.db.handover_notes.findMany({
      where: {
        store_id: store.storeId,
        OR: [
          { service_date: day },
          { service_date: { lte: day }, show_until: { gte: day } },
        ],
      },
      include: WITH_READS,
      orderBy: [{ is_pinned: 'desc' }, { created_at: 'desc' }, { id: 'asc' }],
      take: 100,
    });
    return { items: rows.map((row) => toNote(row, store, actor)) };
  }

  async create(
    store: StoreContext,
    actor: ActorContext,
    input: CreateHandoverInput,
  ): Promise<HandoverNote> {
    const { storeId } = store;
    const author = toEventActor(actor);
    const row = await this.change(storeId, async (tx) => {
      await this.checkPeriod(tx, storeId, input.servicePeriodId);
      await tx.handover_notes.createMany({
        data: {
          id: input.id,
          store_id: storeId,
          service_date: toDate(input.serviceDate),
          show_until: input.showUntil && toDate(input.showUntil),
          service_period_id: input.servicePeriodId,
          body: input.body,
          is_pinned: input.isPinned,
          author_name: author.actorName,
          created_by: author.actorId,
        },
        skipDuplicates: true,
      });
      return this.get(tx, storeId, input.id);
    });
    return toNote(row, store, actor);
  }

  async update(
    store: StoreContext,
    actor: ActorContext,
    noteId: string,
    input: UpdateHandoverInput,
  ): Promise<HandoverNote> {
    const { storeId } = store;
    const row = await this.change(storeId, async (tx) => {
      const before = await this.get(tx, storeId, noteId);
      if (input.showUntil && input.showUntil < isoDate(before.service_date)) {
        throw badRequest('VALIDATION_ERROR', 'date_range');
      }
      await this.checkPeriod(tx, storeId, input.servicePeriodId ?? null);
      await tx.handover_notes.update({
        where: { id: noteId },
        data: {
          body: input.body,
          is_pinned: input.isPinned,
          service_period_id: input.servicePeriodId,
          show_until: input.showUntil && toDate(input.showUntil),
          ...(input.showUntil === null ? { show_until: null } : {}),
          updated_at: new Date(),
        },
        select: { id: true },
      });
      // 中身が変わったら «読んだ» は取り直す
      if (input.body !== undefined && input.body !== before.body) {
        await tx.handover_note_reads.deleteMany({ where: { note_id: noteId } });
      }
      return this.get(tx, storeId, noteId);
    });
    return toNote(row, store, actor);
  }

  async remove({ storeId }: StoreContext, noteId: string): Promise<void> {
    await this.change(
      storeId,
      async (tx) => {
        const row = await this.get(tx, storeId, noteId);
        await tx.handover_notes.delete({
          where: { id: noteId },
          select: { id: true },
        });
        return row;
      },
      'delete',
    );
  }

  /** 読んだ印。共用端末では、名前を選んだ人の印になる */
  async read(
    store: StoreContext,
    actor: ActorContext,
    noteId: string,
  ): Promise<HandoverNote> {
    const { storeId } = store;
    const { actorId, actorName } = toEventActor(actor);
    if (!actorId) throw badRequest('VALIDATION_ERROR', 'reader_required');
    const row = await this.change(storeId, async (tx) => {
      await this.get(tx, storeId, noteId);
      await tx.handover_note_reads.createMany({
        data: {
          note_id: noteId,
          reader_id: actorId,
          reader_name: actorName ?? '',
        },
        skipDuplicates: true,
      });
      return this.get(tx, storeId, noteId);
    });
    return toNote(row, store, actor);
  }

  /** 開いているほかの端末にも届くように、台帳と同じ番号を進める */
  private async change(
    storeId: string,
    work: (tx: Tx) => Promise<Row>,
    op: 'upsert' | 'delete' = 'upsert',
  ): Promise<Row> {
    const { row, seq } = await this.transaction.run(async (tx) => {
      const current = await this.ledger.lockStore(tx, storeId);
      const changed = await work(tx);
      return {
        row: changed,
        seq: await this.ledger.writeChangeLog(tx, storeId, current, [
          {
            entity: 'note',
            entityId: changed.id,
            op,
            serviceDate: isoDate(changed.service_date),
          },
        ]),
      };
    });
    this.writer.announce(storeId, seq);
    return row;
  }

  private async get(tx: Tx, storeId: string, id: string): Promise<Row> {
    const row = await tx.handover_notes.findFirst({
      where: { id, store_id: storeId },
      include: WITH_READS,
    });
    if (!row) throw notFound('NOT_FOUND');
    return row;
  }

  private async checkPeriod(tx: Tx, storeId: string, id: string | null) {
    if (!id) return;
    const period = await tx.service_periods.findFirst({
      where: { id, store_id: storeId },
      select: { id: true },
    });
    if (!period) throw notFound('REFERENCE_NOT_FOUND');
  }
}

function toNote(
  row: Row,
  { permissions }: StoreContext,
  actor: ActorContext,
): HandoverNote {
  const { actorId } = toEventActor(actor);
  return {
    id: row.id,
    serviceDate: isoDate(row.service_date),
    showUntil: row.show_until && isoDate(row.show_until),
    servicePeriodId: row.service_period_id,
    body: permissions.has('guest:read_sensitive') ? row.body : null,
    isPinned: row.is_pinned,
    authorName: row.author_name,
    createdMs: row.created_at.getTime(),
    updatedMs: row.updated_at.getTime(),
    isReadByMe: row.handover_note_reads.some(
      (read) => read.reader_id === actorId,
    ),
    readBy: row.handover_note_reads.map((read) => ({
      name: read.reader_name,
      readMs: read.read_at.getTime(),
    })),
  };
}
