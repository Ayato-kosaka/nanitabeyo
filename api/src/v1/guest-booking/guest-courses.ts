import { Injectable } from '@nestjs/common';
import type {
  GuestCourseList,
  GuestCoursesInput,
} from '@shared/contracts/guestBooking';
import {
  dishFinder,
  findDishInCourse,
  groupCourses,
} from '@shared/domain/courseDish';
import { courseProblemOf } from '@shared/domain/ledger/select';
import { BusinessTransaction } from '../../core/business';
import { readDishDictionary } from '../business/menus/course-dishes';
import { GuestAvailability } from './guest-availability';
import {
  courseTextOf,
  readGuestCourses,
  toGuestCourse,
} from './guest-course-view';
import { GuestStores } from './guest-stores';

/**
 * #2377 予約の画面のコースの選択。
 *
 * 【設計】
 * - 選んだ料理の記載があるコースを先に、ほかの全件を続けて返す。料理との対応は保存せず、毎回、今の文章で判定する。
 * - 人数・曜日・提供の期間・受付の締切・1 日の上限により選べないコースも、理由を付けて返す。
 *   隠すと「コースが無い店舗」と誤って案内することになるため。予約の可否の判定と同じ部品（courseProblemOf）で決める。
 */
@Injectable()
export class GuestCourses {
  constructor(
    private readonly transaction: BusinessTransaction,
    private readonly stores: GuestStores,
    private readonly availability: GuestAvailability,
  ) {}

  async list(
    key: string,
    input: GuestCoursesInput,
    language: string,
  ): Promise<GuestCourseList> {
    const { db } = this.transaction;
    const { storeId } = await this.stores.get(key);
    const [courses, dish, [state]] = await Promise.all([
      readGuestCourses(db, storeId),
      this.selectedDish(input, language),
      this.availability.readDays(
        storeId,
        [input.date],
        input.holdId ? [input.holdId] : [],
      ),
    ]);
    const find = dishFinder(
      dish
        ? await readDishDictionary(
            db,
            storeId,
            courses.flatMap((row) => [row, courseTextOf(row, language)]),
          )
        : { terms: [], items: [], storeName: '' },
    );
    const nowMs = Date.now();
    const groups = groupCourses(
      courses.flatMap((row) => {
        const course = state.courses[row.id];
        // 読み取りの間に追加・削除されたコース。次に開いたときに反映する
        if (!course) return [];
        const problem = courseProblemOf(state, course, {
          nowMs,
          partySize: input.partySize,
          seatTypeId: input.seatTypeId,
          minute: input.minute,
          exceptId: input.holdId,
        });
        // 判定は店舗が書いた文章で行う（訳の有無で並びを変えない）
        const mention = dish && findDishInCourse(find, row, dish.id);
        return [{ course: row, mention, problem }];
      }),
    );
    return {
      dish,
      groups: groups.map(({ kind, itemName, choices }) => ({
        kind,
        itemName,
        courses: choices.map(({ course, mention, problem }) => {
          const shown =
            mention && dish
              ? (findDishInCourse(
                  find,
                  courseTextOf(course, language),
                  dish.id,
                ) ?? mention)
              : null;
          return {
            ...toGuestCourse(course, language),
            excerpt: shown?.excerpt ?? null,
            problem,
          };
        }),
      })),
    };
  }

  /** お客様が選んだ料理。知らない ID・削除した投稿のときは null とし、全件を店舗の順に返す */
  private async selectedDish(
    { dishCategoryId, sourceDishMediaId }: GuestCoursesInput,
    language: string,
  ): Promise<GuestCourseList['dish']> {
    const { db } = this.transaction;
    const select = { id: true, labels: true, label_en: true } as const;
    const found = dishCategoryId
      ? await db.dish_categories.findUnique({
          where: { id: dishCategoryId },
          select,
        })
      : sourceDishMediaId
        ? ((
            await db.dish_media.findFirst({
              where: { id: sourceDishMediaId, deleted_at: null },
              select: { dishes: { select: { dish_categories: { select } } } },
            })
          )?.dishes.dish_categories ?? null)
        : null;
    if (!found) return null;
    const labels = (found.labels ?? {}) as Record<string, string | undefined>;
    return {
      id: found.id,
      name: labels[language] || labels.ja || found.label_en,
    };
  }
}
