import { randomUUID } from 'node:crypto';
import { Injectable } from '@nestjs/common';
import type {
  StoreCopyChange,
  storeCopyInput,
  StoreCopyPart,
  StoreCopyPreview,
  storeCopyPreviewInput,
} from '@shared/contracts/company';
import type { StoreHours, StoreReception } from '@shared/contracts/stores';
import type { MessageChannel } from '@shared/domain/messaging';
import { cutText } from '@shared/domain/storableText';
import type { z } from 'zod';
import {
  type ActorContext,
  AuditService,
  BusinessTransaction,
  conflict,
  notFound,
  type OrganizationContext,
  type StoreContext,
  type Tx,
} from '../../../core/business';
import { LedgerWriter } from '../../../core/ledger';
import { findOrCreateDishes } from '../../dishes/find-or-create-dishes';
import { lockMenu } from '../menus/menu-lock';
import { MENU_ORDER, unsectionedFirst } from '../menus/menu-reader';
import { HoursService } from '../stores/hours.service';
import { ReceptionService } from '../stores/reception.service';
import { lockActiveStore } from '../stores/store-lock';
import { revisionOf } from '../stores/store-values';
import {
  hoursChanges,
  messageChanges,
  type MessageSettingsRow,
  receptionChanges,
  type TemplateRow,
} from './store-copy-changes';

type Input = z.output<typeof storeCopyPreviewInput>;
type Snapshot = {
  reception: StoreReception;
  hours: StoreHours;
  messages: { templates: TemplateRow[]; settings: MessageSettingsRow };
  courses: { id: string; name: string; updated_at: Date }[];
  menus: { id: string; name: string; updated_at: Date }[];
};
const MAX_NAME = 100;

/** 送信に使う文だけを写す。過去に登録された、ほかの経路の文は、写さず、消さない */
const MESSAGE_CHANNEL: MessageChannel = 'email';

/**
 * #2194 同じ会社の別の店舗へ、設定・コース・料理をコピーする。
 *
 * 【設計】
 * - 書き込む前に、何が変わるかを 1 行ずつ見せる。見た後にどちらかの店舗が変わっていたら、書かずに断る。
 * - 受付方法と営業時間は、画面から保存するのと同じ道（検査・台帳・連携先への通知）を通す。
 * - コースと料理は、非公開で追加する。同じ名前のものは変更しない（コピー先で編集した内容を消さない）。
 * - ネット予約の開始・本人確認・卓・写真はコピーしない。写真は、その店舗で撮ったものだから。
 */
@Injectable()
export class StoreCopyService {
  constructor(
    private readonly transaction: BusinessTransaction,
    private readonly reception: ReceptionService,
    private readonly hours: HoursService,
    private readonly ledger: LedgerWriter,
    private readonly audit: AuditService,
  ) {}

  async preview(
    organization: OrganizationContext,
    input: Input,
  ): Promise<StoreCopyPreview> {
    const [from, to] = await this.stores(organization, input);
    const [source, target] = await Promise.all([
      this.snapshot(from),
      this.snapshot(to),
    ]);
    const changes = input.parts.flatMap((part) =>
      changesOf(part, source, target, to),
    );
    return {
      revision: revisionOf([
        input.fromStoreId,
        input.toStoreId,
        input.parts,
        changes,
        source.courses,
        source.menus,
      ]),
      changes,
    };
  }

  async copy(
    organization: OrganizationContext,
    actor: ActorContext,
    input: z.output<typeof storeCopyInput>,
  ): Promise<void> {
    const preview = await this.preview(organization, input);
    if (preview.revision !== input.revision) throw conflict('EDITED_BY_OTHERS');
    const [from, to] = await this.stores(organization, input);
    const isChanged = (part: StoreCopyPart) =>
      preview.changes.some(
        (row) =>
          row.part === part && (row.kind === 'add' || row.kind === 'replace'),
      );
    const parts = input.parts.filter(isChanged);
    if (parts.length === 0) return;
    // 1 つずつ確定する。途中で止まっても、もう一度押せば残りだけが入る（済んだ分は「変更なし」になる）
    for (const part of parts) {
      await this.copyPart(part, from, to, actor);
    }
    await this.transaction.run((tx) =>
      this.audit.record(tx, {
        organizationId: to.organizationId,
        storeId: to.storeId,
        action: 'store.copied',
        targetType: 'store',
        targetId: to.storeId,
        detail: { fromStoreId: from.storeId, parts },
      }),
    );
  }

  private copyPart(
    part: StoreCopyPart,
    from: StoreContext,
    to: StoreContext,
    actor: ActorContext,
  ): Promise<void> {
    switch (part) {
      case 'reception':
        return this.copyReception(from, to);
      case 'hours':
        return this.copyHours(from, to, actor);
      case 'messages':
        return this.copyMessages(from, to);
      case 'courses':
        return this.copyCourses(from, to);
      case 'menus':
        return this.copyMenus(from, to);
    }
  }

  private async copyReception(
    from: StoreContext,
    to: StoreContext,
  ): Promise<void> {
    const [source, target] = await Promise.all([
      this.reception.read(from),
      this.reception.read(to),
    ]);
    const {
      webPausedUntilMs: _paused,
      isVerified: _verified,
      ...rules
    } = source;
    await this.reception.save(to, {
      ...rules,
      revision: target.revision,
      webEnabled: target.webEnabled,
    });
  }

  private async copyHours(
    from: StoreContext,
    to: StoreContext,
    actor: ActorContext,
  ): Promise<void> {
    const [source, target] = await Promise.all([
      this.hours.read(from),
      this.hours.read(to),
    ]);
    await this.hours.save(to, actor, {
      revision: target.revision,
      week: source.week.map((slots) => [...slots]),
      lastOrderFoodMinutes: source.lastOrderFoodMinutes,
      lastOrderDrinkMinutes: source.lastOrderDrinkMinutes,
      holidayRule: source.holidayRule,
      isReceptionSame: source.isReceptionSame,
      lastEntryMinutesBefore: source.lastEntryMinutesBefore,
      periods: source.periods.map(({ id: _id, ...period }) => ({
        ...period,
        startMinutes: [...period.startMinutes],
      })),
    });
  }

  private async copyMessages(
    from: StoreContext,
    to: StoreContext,
  ): Promise<void> {
    await this.transaction.run(async (tx) => {
      const { templates, settings } = await readMessages(tx, from.storeId);
      await tx.message_templates.deleteMany({
        where: { store_id: to.storeId, channel: MESSAGE_CHANNEL },
      });
      await tx.message_templates.createMany({
        data: templates.map((row) => ({ ...row, store_id: to.storeId })),
      });
      await tx.store_settings.update({
        where: { store_id: to.storeId },
        data: { ...settings, updated_at: new Date() },
        select: { store_id: true },
      });
    });
  }

  private async copyCourses(
    from: StoreContext,
    to: StoreContext,
  ): Promise<void> {
    const seq = await this.transaction.run(async (tx) => {
      const changed = await this.ledger.noteStructureChange(
        tx,
        to.storeId,
        'course',
        to.storeId,
      );
      const [courses, existing, periodIds, seatTypeIds, last] =
        await Promise.all([
          tx.courses.findMany({
            where: { store_id: from.storeId },
            orderBy: [{ sort_order: 'asc' }, { id: 'asc' }],
          }),
          tx.courses.findMany({
            where: { store_id: to.storeId },
            select: { name: true },
          }),
          this.sameNames(tx, 'service_periods', from.storeId, to.storeId),
          this.sameNames(tx, 'seat_types', from.storeId, to.storeId),
          tx.courses.aggregate({
            where: { store_id: to.storeId },
            _max: { sort_order: true },
          }),
        ]);
      const names = new Set(existing.map((row) => row.name));
      const rows = courses.filter((row) => !names.has(row.name));
      await tx.courses.createMany({
        data: rows.map((row, index) => ({
          ...row,
          id: randomUUID(),
          store_id: to.storeId,
          image_paths: [],
          translations: row.translations ?? {},
          service_period_ids: mapped(row.service_period_ids, periodIds),
          seat_type_ids: mapped(row.seat_type_ids, seatTypeIds),
          is_active: false,
          sort_order: (last._max.sort_order ?? -1) + 1 + index,
          created_at: new Date(),
          updated_at: new Date(),
          lock_no: 0,
        })),
      });
      return changed;
    });
    this.ledger.announce(to.storeId, seq);
  }

  /** 時間帯・席の種類は店舗ごとの行なので、名前の同じものへ付け替える */
  private async sameNames(
    tx: Tx,
    table: 'service_periods' | 'seat_types',
    from: string,
    to: string,
  ): Promise<Map<string, string>> {
    const select = { id: true, name: true } as const;
    // 席の種類は、使わなくなると行を削除するため、有効かどうかの列が無い。
    // 条件を変数で共有すると、無い列を型の検査で見つけられないため、表ごとに書く
    const read = (storeId: string): Promise<{ id: string; name: string }[]> =>
      table === 'seat_types'
        ? tx.seat_types.findMany({ where: { store_id: storeId }, select })
        : tx.service_periods.findMany({
            where: { store_id: storeId, is_active: true },
            select,
          });
    const target = new Map((await read(to)).map((row) => [row.name, row.id]));
    return new Map(
      (await read(from)).flatMap((row) => {
        const id = target.get(row.name);
        return id ? [[row.id, id] as const] : [];
      }),
    );
  }

  /** 見出しと料理の種類は、コピー先の同じものへ入れ、無ければ作る。写真・動画と投稿の関連付けは写さない */
  private async copyMenus(from: StoreContext, to: StoreContext): Promise<void> {
    const { restaurantId } = to;
    if (!restaurantId) return;
    await this.transaction.run(
      async (tx) => {
        await lockActiveStore(tx, to.storeId);
        await lockMenu(tx, to.storeId);
        const [found, sections, existing, sectionsOfTarget] = await Promise.all(
          [
            tx.restaurant_menu_items.findMany({
              where: { owner_store_id: from.storeId, deleted_at: null },
              orderBy: MENU_ORDER,
              include: {
                restaurant_menu_item_options: true,
                dishes: { select: { category_id: true } },
              },
            }),
            tx.restaurant_menu_sections.findMany({
              where: { owner_store_id: from.storeId },
              orderBy: [{ sort_order: 'asc' }, { id: 'asc' }],
            }),
            tx.restaurant_menu_items.findMany({
              where: { owner_store_id: to.storeId, deleted_at: null },
              select: { name: true, sort_order: true },
            }),
            tx.restaurant_menu_sections.findMany({
              where: { owner_store_id: to.storeId },
              select: { id: true, name: true, sort_order: true },
            }),
          ],
        );
        const names = new Set(existing.map((row) => row.name));
        const items = found.filter((row) => !names.has(row.name));
        const now = new Date();
        const fresh = { created_at: now, updated_at: now };

        const idOfName = new Map(
          sectionsOfTarget.map((row) => [row.name, row.id]),
        );
        const used = new Set(items.map((row) => row.section_id));
        const added = sections.filter(
          (row) => used.has(row.id) && !idOfName.has(row.name),
        );
        const firstSection = nextOrder(sectionsOfTarget);
        for (const row of added) idOfName.set(row.name, randomUUID());
        await tx.restaurant_menu_sections.createMany({
          data: added.map((row, index) => ({
            ...row,
            ...fresh,
            id: idOfName.get(row.name),
            restaurant_id: restaurantId,
            owner_store_id: to.storeId,
            translations: row.translations ?? {},
            sort_order: firstSection + index,
          })),
        });
        const sectionOf = new Map(
          sections.map((row) => [row.id, idOfName.get(row.name) ?? null]),
        );

        const ids = new Map(items.map((row) => [row.id, randomUUID()]));
        const firstItem = nextOrder(existing);
        const dishIds = await findOrCreateDishes(
          tx,
          restaurantId,
          items.flatMap((row) => row.dishes?.category_id ?? []),
        );
        await tx.restaurant_menu_items.createMany({
          data: items.map(
            (
              { restaurant_menu_item_options: _options, dishes: dish, ...row },
              index,
            ) => ({
              ...row,
              ...fresh,
              lock_no: 0,
              id: ids.get(row.id),
              restaurant_id: restaurantId,
              owner_store_id: to.storeId,
              section_id: row.section_id && sectionOf.get(row.section_id),
              dish_id: dish && dishIds.get(dish.category_id),
              translations: row.translations ?? {},
              is_published: false,
              is_available: true,
              lunch_sold_out_on: null,
              dinner_sold_out_on: null,
              sort_order: firstItem + index,
              // 同じ料理でも、厨房が違えば混入の有無が変わる。店舗ごとに確認し直してもらう
              allergen_status: 'unchecked',
              allergens: [],
              may_contain: [],
              allergen_checked_at: null,
            }),
          ),
        });
        await tx.restaurant_menu_item_options.createMany({
          data: items.flatMap((item) =>
            item.restaurant_menu_item_options.map((option) => ({
              ...option,
              id: randomUUID(),
              menu_item_id: ids.get(item.id) as string,
              translations: option.translations ?? {},
            })),
          ),
        });
      },
      { timeoutMs: 20_000 },
    );
  }

  /** 2 店舗とも、この会社の、閉店していない店舗か */
  private async stores(
    organization: OrganizationContext,
    { fromStoreId, toStoreId }: { fromStoreId: string; toStoreId: string },
  ): Promise<[StoreContext, StoreContext]> {
    const rows = await this.transaction.db.stores.findMany({
      where: {
        id: { in: [fromStoreId, toStoreId] },
        organization_id: organization.organizationId,
        status: { not: 'closed' },
      },
    });
    const contextOf = (id: string): StoreContext => {
      const row = rows.find((store) => store.id === id);
      if (!row) throw notFound('STORE_NOT_FOUND');
      return {
        ...organization,
        storeId: row.id,
        restaurantId: row.restaurant_id,
        timezone: row.timezone,
        isDemo: row.is_demo,
        isVerified: row.verification_status === 'verified',
        status: row.status as StoreContext['status'],
        features: new Set(),
      };
    };
    return [contextOf(fromStoreId), contextOf(toStoreId)];
  }

  private async snapshot(store: StoreContext): Promise<Snapshot> {
    const { db } = this.transaction;
    const [reception, hours, messages, courses, menus] = await Promise.all([
      this.reception.read(store),
      this.hours.read(store),
      readMessages(db, store.storeId),
      db.courses.findMany({
        where: { store_id: store.storeId },
        orderBy: [{ sort_order: 'asc' }, { id: 'asc' }],
        select: { id: true, name: true, updated_at: true },
      }),
      db.restaurant_menu_items.findMany({
        where: { owner_store_id: store.storeId, deleted_at: null },
        orderBy: MENU_ORDER,
        select: { id: true, name: true, updated_at: true, section_id: true },
      }),
    ]);
    return {
      reception,
      hours,
      messages,
      courses,
      menus: unsectionedFirst(menus),
    };
  }
}

function changesOf(
  part: StoreCopyPart,
  source: Snapshot,
  target: Snapshot,
  to: StoreContext,
): StoreCopyChange[] {
  switch (part) {
    case 'reception':
      return receptionChanges(source.reception, target.reception);
    case 'hours':
      return hoursChanges(source.hours, target.hours);
    case 'messages':
      return messageChanges(source.messages, target.messages);
    case 'courses':
    case 'menus': {
      const names = new Set(target[part].map((row) => row.name));
      return source[part].map(({ name }) => ({
        part,
        label: cutText(name, MAX_NAME),
        kind:
          names.has(name) || (part === 'menus' && !to.restaurantId)
            ? ('skip' as const)
            : ('add' as const),
        before: null,
        after: null,
      }));
    }
  }
}

const nextOrder = (rows: readonly { sort_order: number }[]) =>
  rows.reduce((max, row) => Math.max(max, row.sort_order), -1) + 1;
const mapped = (ids: readonly string[], names: Map<string, string>) =>
  ids.flatMap((id) => names.get(id) ?? []);

async function readMessages(tx: Tx, storeId: string) {
  const [templates, settings] = await Promise.all([
    tx.message_templates.findMany({
      where: { store_id: storeId, channel: MESSAGE_CHANNEL },
      orderBy: [{ kind: 'asc' }, { language: 'asc' }],
      select: {
        kind: true,
        channel: true,
        language: true,
        is_enabled: true,
        subject: true,
        body: true,
      },
    }),
    tx.store_settings.findUniqueOrThrow({
      where: { store_id: storeId },
      select: { remind_enabled: true, remind_hours_before: true },
    }),
  ]);
  return { templates, settings };
}
