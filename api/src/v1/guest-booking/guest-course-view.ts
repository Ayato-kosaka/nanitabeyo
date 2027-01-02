import type { GuestCourse } from '@shared/contracts/guestBooking';
import type { CourseText } from '@shared/domain/courseDish';
import { storeImageOf } from '@shared/domain/storeImage';
import type { courses as CourseRow } from '../../../../shared/prisma/client';
import type { Tx } from '../../core/business';
import { env } from '../../core/config/env';
import { translate } from './translate';

/** お客様が選べるコース（提供中で、ネット予約に出しているもの）。並びは店舗の順 */
export const readGuestCourses = (db: Tx, storeId: string) =>
  db.courses.findMany({
    where: { store_id: storeId, is_active: true, is_web_visible: true },
    orderBy: [{ sort_order: 'asc' }, { id: 'asc' }],
  });

export const courseTextOf = (
  course: CourseRow,
  language: string,
): CourseText => {
  const text = translate(course.translations, language);
  return {
    name: text.name ?? course.name,
    description: text.description ?? course.description,
  };
};

export const toGuestCourse = (
  course: CourseRow,
  language: string,
): GuestCourse => ({
  id: course.id,
  ...courseTextOf(course, language),
  priceAmount:
    course.price_amount === null ? null : Number(course.price_amount),
  priceCurrency: course.price_currency,
  priceUnit: course.price_unit as GuestCourse['priceUnit'],
  durationMinutes: course.duration_minutes,
  minParty: course.min_party,
  maxParty: course.max_party,
  imageUrls: course.image_paths.flatMap(
    (path) =>
      storeImageOf(path, `https://${env.CDN_PUBLIC_HOST}`)?.mediumUrl ?? [],
  ),
});
