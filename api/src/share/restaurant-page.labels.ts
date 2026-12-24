// api/src/share/restaurant-page.labels.ts
//
// #2194 店ページ（`/s/restaurants/:id`）の文言。
// アプリの翻訳（`app-expo/locales/*.json`）は Web バンドル側の資産で API から読めないので、
// このページに出る語だけを持つ。増やすときはアプリの店詳細と同じ語を使う。

import type { PublicLocale } from '@shared/v1/constants/publicLocales';

export type RestaurantPageLabels = {
  address: string;
  hours: string;
  closed: string;
  permanentlyClosed: string;
  nextDay: string;
  phone: string;
  map: string;
  social: string;
  open: string;
  reviews: (count: number) => string;
};

/** アプリ側の `SITE_NAME_BY_PUBLIC_LOCALE`（app-expo/constants/seoLocales.ts）と同じ名前 */
export function siteNameOf(locale: PublicLocale): string {
  return locale === 'ja-JP' ? 'なに食べよ' : 'CraveCatch';
}

export const RESTAURANT_PAGE_LABELS: Record<
  PublicLocale,
  RestaurantPageLabels
> = {
  'ja-JP': {
    address: '住所',
    hours: '営業時間',
    closed: '定休',
    permanentlyClosed: '閉店しました',
    nextDay: '翌',
    phone: '電話',
    map: '地図で見る',
    social: '店の SNS',
    open: 'この店のページを開く',
    reviews: (count) => `レビュー ${count}件`,
  },
  'en-US': {
    address: 'Address',
    hours: 'Opening hours',
    closed: 'Closed',
    permanentlyClosed: 'Permanently closed',
    nextDay: 'next day',
    phone: 'Phone',
    map: 'View on map',
    social: 'Social media',
    open: 'Open this restaurant',
    reviews: (count) => `${count} ${count === 1 ? 'review' : 'reviews'}`,
  },
  'fr-FR': {
    address: 'Adresse',
    hours: "Horaires d'ouverture",
    closed: 'Fermé',
    permanentlyClosed: 'Définitivement fermé',
    nextDay: 'le lendemain',
    phone: 'Téléphone',
    map: 'Voir sur la carte',
    social: 'Réseaux sociaux',
    open: 'Ouvrir la page du restaurant',
    reviews: (count) => `${count} avis`,
  },
  'zh-CN': {
    address: '地址',
    hours: '营业时间',
    closed: '休息',
    permanentlyClosed: '已停业',
    nextDay: '次日',
    phone: '电话',
    map: '查看地图',
    social: '店铺社交账号',
    open: '打开餐厅页面',
    reviews: (count) => `${count} 条评价`,
  },
  'ar-SA': {
    address: 'العنوان',
    hours: 'ساعات العمل',
    closed: 'مغلق',
    permanentlyClosed: 'مغلق نهائيًا',
    nextDay: 'اليوم التالي',
    phone: 'الهاتف',
    map: 'عرض على الخريطة',
    social: 'حسابات التواصل الاجتماعي',
    open: 'فتح صفحة المطعم',
    reviews: (count) => `المراجعات: ${count}`,
  },
  'ko-KR': {
    address: '주소',
    hours: '영업시간',
    closed: '정기휴무',
    permanentlyClosed: '폐업한 매장입니다',
    nextDay: '다음 날',
    phone: '전화',
    map: '지도에서 보기',
    social: '매장 SNS',
    open: '매장 페이지 열기',
    reviews: (count) => `리뷰 ${count}개`,
  },
  'es-ES': {
    address: 'Dirección',
    hours: 'Horario',
    closed: 'Cerrado',
    permanentlyClosed: 'Cerrado permanentemente',
    nextDay: 'día siguiente',
    phone: 'Teléfono',
    map: 'Ver en el mapa',
    social: 'Redes sociales',
    open: 'Abrir la página del restaurante',
    reviews: (count) => `${count} ${count === 1 ? 'reseña' : 'reseñas'}`,
  },
  'hi-IN': {
    address: 'पता',
    hours: 'खुलने का समय',
    closed: 'बंद',
    permanentlyClosed: 'स्थायी रूप से बंद',
    nextDay: 'अगले दिन',
    phone: 'फ़ोन',
    map: 'मानचित्र पर देखें',
    social: 'सोशल मीडिया',
    open: 'रेस्तराँ का पेज खोलें',
    reviews: (count) => `${count} समीक्षाएँ`,
  },
};
