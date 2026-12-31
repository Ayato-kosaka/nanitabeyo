import type { Amenity, PaymentMethod } from '@shared/contracts/stores';
import { cutText } from '@shared/domain/storableText';

export type PageFact = {
  label: string;
  keywords: readonly string[];
  answer: string;
};
export type PageProfile = {
  access_note: string | null;
  payment_methods: readonly string[];
  amenities: readonly string[];
  has_private_room: boolean | null;
  can_private_hire: boolean | null;
  has_parking: boolean | null;
  welcomes_children: boolean | null;
  smoking: string | null;
};

const PAYMENTS: Readonly<Record<PaymentMethod, string>> = {
  cash: '現金',
  credit_card: 'クレジットカード',
  e_money: '電子マネー',
  qr_payment: 'QRコード決済',
  transit_card: '交通系ICカード',
};
const SMOKING: Readonly<Record<string, string>> = {
  none: '全席禁煙です。',
  separated: '禁煙席と喫煙席がございます。',
  all: '全席でお吸いいただけます。',
  heated_only: '加熱式たばこだけ、お吸いいただけます。',
};
/** あると答えられる設備。無い設備は «無い» と登録されていないので、答えずに店の人へ回す */
const AMENITY_FACTS: Partial<Record<Amenity, PageFact>> = {
  wifi: {
    label: 'Wi-Fi',
    keywords: ['wifi', 'wi-fi', 'ワイファイ'],
    answer: 'Wi-Fiをお使いいただけます。',
  },
  stroller_ok: {
    label: 'ベビーカー',
    keywords: ['ベビーカー'],
    answer: 'ベビーカーのままお入りいただけます。',
  },
  kids_chair: {
    label: '子ども用の椅子',
    keywords: ['子供用の椅子', '子ども用の椅子', 'キッズチェア'],
    answer: 'お子さま用の椅子がございます。',
  },
  kids_menu: {
    label: '子ども向けの料理',
    keywords: ['子供向け', '子ども向け', 'キッズメニュー', 'お子様メニュー'],
    answer: 'お子さま向けのお料理がございます。',
  },
  wheelchair_ok: {
    label: '車椅子',
    keywords: ['車椅子', '車いす'],
    answer: '車椅子のままお入りいただけます。',
  },
  pets_ok: {
    label: 'ペット',
    keywords: ['ペット', '犬', '猫'],
    answer: 'ペットとご一緒にお入りいただけます。',
  },
  takeout: {
    label: '持ち帰り',
    keywords: ['持ち帰り', 'テイクアウト'],
    answer: 'お持ち帰りを承っております。',
  },
};

const hasOrNot = (has: boolean, what: string) =>
  has ? `${what}がございます。` : `${what}はございません。`;

/** #2194 店のページに書いてあることを、電話でそのまま答えられる文にする。書いていないことは入れない */
export function factsOfPage(profile: PageProfile | null): PageFact[] {
  if (!profile) return [];
  const methods = profile.payment_methods.flatMap(
    (method) => PAYMENTS[method as PaymentMethod] ?? [],
  );
  const smoking = SMOKING[profile.smoking ?? ''];
  const access = profile.access_note?.replace(/\s+/g, ' ').trim();
  const facts: (PageFact | false | null | undefined)[] = [
    profile.has_parking !== null && {
      label: '駐車場',
      keywords: ['駐車', 'パーキング', '車で'],
      answer: hasOrNot(profile.has_parking, '駐車場'),
    },
    methods.length > 0 && {
      label: 'お支払い方法',
      keywords: ['支払', 'カード', '現金', '電子マネー', 'QR', 'ペイ'],
      answer: `お支払いは、${methods.join('、')}をお使いいただけます。`,
    },
    smoking !== undefined && {
      label: 'たばこ',
      keywords: ['たばこ', '煙草', '禁煙', '喫煙'],
      answer: smoking,
    },
    profile.has_private_room !== null && {
      label: '個室',
      keywords: ['個室'],
      answer: hasOrNot(profile.has_private_room, '個室'),
    },
    profile.can_private_hire !== null && {
      label: '貸切',
      keywords: ['貸切', '貸し切り'],
      answer: profile.can_private_hire
        ? '貸切を承っております。'
        : '貸切は承っておりません。',
    },
    ...profile.amenities.map((name) => AMENITY_FACTS[name as Amenity]),
    profile.welcomes_children !== null && {
      label: 'お子さま連れ',
      keywords: ['子供', '子ども', '赤ちゃん', '子連れ'],
      answer: profile.welcomes_children
        ? 'お子さま連れのお客様も、ぜひお越しください。'
        : 'お子さま連れでのご来店は、ご遠慮いただいております。',
    },
    !!access && {
      label: '行き方',
      keywords: ['行き方', '道順', '最寄', '場所', 'アクセス'],
      answer: cutText(access, 200),
    },
  ];
  return facts.filter((fact): fact is PageFact => !!fact);
}
