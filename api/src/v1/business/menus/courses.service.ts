import { randomUUID } from 'node:crypto';
import { Injectable } from '@nestjs/common';
import {
  type CourseList,
  courseProblems,
  type createCourseInput,
  type StoreCourse,
  type updateCourseInput,
} from '@shared/contracts/courses';
import type { PolicyKind } from '@shared/domain/cancellationFee';
import { dishesInCourse, dishFinder } from '@shared/domain/courseDish';
import { type Translations, withoutStaleDrafts } from '@shared/domain/menu';
import { conditionsFromJson } from '@shared/domain/paymentPolicy';
import type { StoreImage } from '@shared/domain/storeImage';
import { cutText } from '@shared/domain/storableText';
import type { z } from 'zod';
import type { Prisma } from '../../../../../shared/prisma/client';
import {
  AuditService,
  badRequest,
  BusinessTransaction,
  conflict,
  notFound,
  type StoreContext,
  type Tx,
  unprocessable,
} from '../../../core/business';
import { LedgerWriter } from '../../../core/ledger';
import { assertOwnImage } from '../media/image-intake';
import { toStoreImage } from '../media/store-image-files';
import { readDishDictionary } from './course-dishes';
import { isRenamed } from './menu-lock';
import { categoryName } from './menu-reader';

const MAX_COURSES = 200;
type Row = Prisma.coursesGetPayload<object>;
type Fields = Omit<z.output<typeof createCourseInput>, 'id' | 'name'> & {
  name?: string;
};

/**
 * #2197 コース。
 *
 * 【設計】コースは台帳と空きの計算が読むので、直したら必ず台帳へ合図を出す（`noteStructureChange`）。
 * 出さないと、開きっぱなしの端末が前の値段・時間のまま予約を取り続ける。
 */
@Injectable()
export class CoursesService {
  constructor(
    private readonly transaction: BusinessTransaction,
    private readonly ledger: LedgerWriter,
    private readonly audit: AuditService,
  ) {}

  async list(store: StoreContext): Promise<CourseList> {
    const db = this.transaction.db;
    const where = { store_id: store.storeId };
    const [courses, servicePeriods, seatTypes, upcoming, policies] =
      await Promise.all([
        db.courses.findMany({
          where,
          orderBy: [
            { sort_order: 'asc' },
            { created_at: 'asc' },
            { id: 'asc' },
          ],
        }),
        db.service_periods.findMany({
          where,
          orderBy: { start_minute: 'asc' },
          select: {
            id: true,
            name: true,
            start_minute: true,
            end_minute: true,
          },
        }),
        db.seat_types.findMany({
          where,
          orderBy: { sort_order: 'asc' },
          select: { id: true, name: true },
        }),
        this.countUpcoming(store.storeId),
        this.readPolicies(store.storeId),
      ]);
    const dishNames = await this.readDishNames(store.storeId, courses);
    return {
      courses: courses.map((row) => ({
        ...toCourse(row),
        upcomingCount: upcoming.get(row.id) ?? 0,
        dishNames: dishNames.get(row.id) ?? [],
        payment: paymentOf(policies, row.id),
      })),
      servicePeriods: servicePeriods.map((row) => ({
        id: row.id,
        name: row.name,
        startMinute: row.start_minute,
        endMinute: row.end_minute,
      })),
      seatTypes,
    };
  }

  async create(
    store: StoreContext,
    { id, ...input }: z.output<typeof createCourseInput>,
  ): Promise<StoreCourse> {
    await this.change(store, id, async (tx) => {
      await this.assertReferences(tx, store.storeId, input);
      const sortOrder = await this.nextOrder(tx, store.storeId);
      const { count } = await tx.courses.createMany({
        data: {
          ...toColumns(input),
          id,
          store_id: store.storeId,
          name: input.name,
          sort_order: sortOrder,
        },
        skipDuplicates: true,
      });
      if (count > 0) return this.record(tx, store, 'course.created', id);
      // #2397 応答を受信できなかった登録の送信し直し。登録した後に変更されていなければ、送られてきた内容にする
      const { lock_no: lockNo } = await this.find(tx, store.storeId, id);
      if (lockNo > 0) throw conflict('ALREADY_REGISTERED');
      await tx.courses.update({
        where: { id },
        data: {
          ...toColumns(input),
          updated_at: new Date(),
          lock_no: { increment: 1 },
        },
        select: { id: true },
      });
      await this.record(tx, store, 'course.changed', id, {
        fields: Object.keys(input),
      });
    });
    return this.one(store, id);
  }

  async copy(store: StoreContext, courseId: string): Promise<StoreCourse> {
    const id = randomUUID();
    await this.change(store, id, async (tx) => {
      const source = await this.find(tx, store.storeId, courseId);
      await tx.courses.create({
        data: {
          ...source,
          translations: source.translations ?? {},
          id,
          name: `${cutText(source.name, 90)}（写し）`,
          // 直し終わる前に、同じ名前のコースが 2 つ客に見えないように
          is_active: false,
          sort_order: await this.nextOrder(tx, store.storeId),
          created_at: new Date(),
          updated_at: new Date(),
          lock_no: 0,
        },
        select: { id: true },
      });
      await this.record(tx, store, 'course.created', id, {
        copiedFrom: courseId,
      });
    });
    return this.one(store, id);
  }

  async update(
    store: StoreContext,
    courseId: string,
    { lockNo, ...input }: z.output<typeof updateCourseInput>,
  ): Promise<StoreCourse> {
    await this.change(store, courseId, async (tx) => {
      const before = await this.find(tx, store.storeId, courseId);
      if (before.lock_no !== lockNo) throw conflict('EDITED_BY_OTHERS');
      const current = toCourse(before);
      const sent = Object.fromEntries(
        Object.entries(input).filter(([, value]) => value !== undefined),
      );
      const [problem] = courseProblems({
        ...current,
        daysOfWeek: undefined,
        servicePeriodIds: undefined,
        seatTypeIds: undefined,
        ...sent,
      });
      if (problem)
        throw badRequest('VALIDATION_ERROR', problem.message, {
          issues: [
            { path: problem.path, code: 'custom', message: problem.message },
          ],
        });
      await this.assertReferences(tx, store.storeId, input);
      await tx.courses.update({
        where: { id: courseId },
        data: {
          ...toColumns(
            isRenamed(current, input)
              ? {
                  ...input,
                  translations: withoutStaleDrafts(
                    current.translations,
                    input.translations,
                  ),
                }
              : input,
          ),
          updated_at: new Date(),
          lock_no: { increment: 1 },
        },
        select: { id: true },
      });
      await this.record(tx, store, 'course.changed', courseId, {
        fields: Object.keys(sent),
      });
    });
    return this.one(store, courseId);
  }

  /** 予約に使われたコースは消せない（後から «何を頼んだ予約か» が分からなくなる）。止めるだけにする */
  async remove(store: StoreContext, courseId: string): Promise<void> {
    await this.change(store, courseId, async (tx) => {
      await this.find(tx, store.storeId, courseId);
      const used = await tx.reservation_courses.count({
        where: { course_id: courseId },
      });
      if (used > 0) throw conflict('COURSE_IN_USE');
      await tx.courses.delete({ where: { id: courseId } });
      await this.record(tx, store, 'course.deleted', courseId);
    });
  }

  async reorder(store: StoreContext, ids: readonly string[]): Promise<void> {
    await this.change(
      store,
      ids[0],
      (tx) => tx.$executeRaw`
        UPDATE booking.courses SET sort_order = wanted.position - 1
        FROM unnest(${[...ids]}::uuid[]) WITH ORDINALITY AS wanted(id, position)
        WHERE booking.courses.id = wanted.id AND booking.courses.store_id = ${store.storeId}::uuid`,
    );
  }

  /** 店の行をロックしてから直し、確定したら台帳の端末へ知らせる */
  private async change(
    store: StoreContext,
    courseId: string,
    work: (tx: Tx) => Promise<unknown>,
  ): Promise<void> {
    const seq = await this.transaction.run(async (tx) => {
      const next = await this.ledger.noteStructureChange(
        tx,
        store.storeId,
        'course',
        courseId,
      );
      await work(tx);
      return next;
    });
    this.ledger.announce(store.storeId, seq);
  }

  private async one(store: StoreContext, id: string): Promise<StoreCourse> {
    const { courses } = await this.list(store);
    const found = courses.find((course) => course.id === id);
    if (!found) throw notFound('NOT_FOUND');
    return found;
  }

  private async find(tx: Tx, storeId: string, id: string): Promise<Row> {
    const row = await tx.courses.findFirst({
      where: { id, store_id: storeId },
    });
    if (!row) throw notFound('NOT_FOUND');
    return row;
  }

  /** 画像・受付の時間・席の種類が、この店のものか */
  private async assertReferences(
    tx: Tx,
    storeId: string,
    input: Pick<Fields, 'imagePaths' | 'servicePeriodIds' | 'seatTypeIds'>,
  ): Promise<void> {
    input.imagePaths?.forEach((path) => assertOwnImage(storeId, path));
    const periodIds = [...new Set(input.servicePeriodIds ?? [])];
    const seatTypeIds = [...new Set(input.seatTypeIds ?? [])];
    const where = (ids: string[]) => ({
      store_id: storeId,
      id: { in: ids },
    });
    const periods = await tx.service_periods.count({ where: where(periodIds) });
    const seats = await tx.seat_types.count({ where: where(seatTypeIds) });
    if (periods !== periodIds.length || seats !== seatTypeIds.length)
      throw notFound('NOT_FOUND');
  }

  private async nextOrder(tx: Tx, storeId: string): Promise<number> {
    const { _count, _max } = await tx.courses.aggregate({
      where: { store_id: storeId },
      _count: true,
      _max: { sort_order: true },
    });
    if (_count >= MAX_COURSES)
      throw unprocessable('TOO_MANY_ROWS', 'too many courses', {
        max: MAX_COURSES,
      });
    return (_max.sort_order ?? -1) + 1;
  }

  private async countUpcoming(storeId: string): Promise<Map<string, number>> {
    const rows = await this.transaction.db.$queryRaw<
      { id: string; count: number }[]
    >`
      SELECT line.course_id AS id, count(DISTINCT line.reservation_id)::int AS count
      FROM booking.reservation_courses line
      JOIN booking.reservations reservation ON reservation.id = line.reservation_id
      WHERE reservation.store_id = ${storeId}::uuid AND line.course_id IS NOT NULL
        AND reservation.start_at > now() AND reservation.status IN ('requested', 'confirmed')
      GROUP BY line.course_id`;
    return new Map(rows.map((row) => [row.id, row.count]));
  }

  /** そのコースが先に表示される料理の名前。お客様の予約の画面と同じ判定で決める */
  private async readDishNames(
    storeId: string,
    courses: readonly Row[],
  ): Promise<Map<string, string[]>> {
    const { db } = this.transaction;
    const dictionary = await readDishDictionary(db, storeId, courses);
    const find = dishFinder(dictionary);
    const found = courses.map((row) => ({
      id: row.id,
      dishIds: new Set(dishesInCourse(find, dictionary, row)),
    }));
    const categories = await db.dish_categories.findMany({
      where: { id: { in: found.flatMap(({ dishIds }) => [...dishIds]) } },
      select: { id: true, labels: true, label_en: true },
    });
    return new Map(
      found.map(({ id, dishIds }) => [
        id,
        categories
          .filter((row) => dishIds.has(row.id))
          .map(categoryName)
          .sort(),
      ]),
    );
  }

  /** いま効いている決済の規則（同じ規則は新しい版だけ） */
  private async readPolicies(storeId: string) {
    const rows = await this.transaction.db.reservation_policies.findMany({
      where: {
        store_id: storeId,
        is_active: true,
        published_at: { not: null },
      },
      orderBy: { version: 'desc' },
      distinct: ['policy_key'],
      select: { name: true, kind: true, priority: true, conditions: true },
    });
    return rows
      .flatMap((row) => {
        const conditions = conditionsFromJson(row.conditions);
        return conditions
          ? [{ ...row, kind: row.kind as PolicyKind, conditions }]
          : [];
      })
      .sort((a, b) => a.priority - b.priority);
  }

  private record = (
    tx: Tx,
    store: StoreContext,
    action: string,
    targetId: string,
    detail?: Record<string, string | string[]>,
  ) =>
    this.audit.record(tx, {
      organizationId: store.organizationId,
      storeId: store.storeId,
      action,
      targetType: 'course',
      targetId,
      detail,
    });
}

type Policy = Awaited<ReturnType<CoursesService['readPolicies']>>[number];
/** 上から見て、このコースの予約に最初に当たる規則。人数や曜日で変わるときは isConditional */
function paymentOf(
  policies: readonly Policy[],
  courseId: string,
): StoreCourse['payment'] {
  const found = policies.find(
    ({ conditions: { target, courseIds } }) =>
      target === 'any' ||
      (target === 'course' &&
        (courseIds.length === 0 || courseIds.includes(courseId))),
  );
  if (!found) return null;
  const { minParty, maxParty, daysOfWeek } = found.conditions;
  return {
    name: found.name,
    kind: found.kind,
    isConditional:
      minParty !== null || maxParty !== null || daysOfWeek.length > 0,
  };
}

const iso = (date: Date | null) => date?.toISOString().slice(0, 10) ?? null;
const toDate = (date: string | null | undefined) =>
  date ? new Date(date) : date;

const toCourse = (
  row: Row,
): Omit<StoreCourse, 'upcomingCount' | 'dishNames' | 'payment'> => ({
  id: row.id,
  name: row.name,
  description: row.description,
  priceAmount: row.price_amount === null ? null : Number(row.price_amount),
  priceCurrency: row.price_currency,
  priceUnit: row.price_unit as StoreCourse['priceUnit'],
  durationMinutes: row.duration_minutes,
  minParty: row.min_party,
  maxParty: row.max_party,
  leadMinutes: row.lead_minutes,
  cutoffDays: row.cutoff_days,
  cutoffMinute: row.cutoff_minute,
  dailyLimit: row.daily_limit,
  daysOfWeek: row.days_of_week,
  availableFrom: iso(row.available_from),
  availableUntil: iso(row.available_until),
  servicePeriodIds: row.service_period_ids,
  seatTypeIds: row.seat_type_ids,
  images: row.image_paths.flatMap((path): StoreImage[] => {
    const image = toStoreImage(path);
    return image ? [image] : [];
  }),
  translations: row.translations as Translations,
  isWebVisible: row.is_web_visible,
  isActive: row.is_active,
  sortOrder: row.sort_order,
  lockNo: row.lock_no,
});

/** 送られてきた項目だけの列。undefined は «直さない» */
const toColumns = (input: Fields) => ({
  name: input.name,
  description: input.description,
  price_amount: input.priceAmount,
  price_unit: input.priceUnit,
  duration_minutes: input.durationMinutes,
  min_party: input.minParty,
  max_party: input.maxParty,
  lead_minutes: input.leadMinutes,
  cutoff_days: input.cutoffDays,
  cutoff_minute: input.cutoffMinute,
  daily_limit: input.dailyLimit,
  days_of_week: input.daysOfWeek && [...new Set(input.daysOfWeek)].sort(),
  image_paths: input.imagePaths,
  translations: input.translations,
  available_from: toDate(input.availableFrom),
  available_until: toDate(input.availableUntil),
  service_period_ids: input.servicePeriodIds,
  seat_type_ids: input.seatTypeIds,
  is_web_visible: input.isWebVisible,
  is_active: input.isActive,
});
