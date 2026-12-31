import type { MenuLanguage, Translations } from '@shared/domain/menu';
import type { ReadItem, ReadPage } from '@shared/domain/menuReading';
import { MenuAssistant, type SourceText } from './menu-assistant';

const item = (
  section: string,
  name: string,
  price: number | null,
  part: Partial<ReadItem> = {},
): ReadItem => ({
  section,
  name,
  description: null,
  price,
  priceWithTax: null,
  lunchPrice: null,
  servingSlots: [],
  priceNote: null,
  isAlcohol: false,
  isNameUnsure: false,
  isPriceUnsure: false,
  ...part,
});

/** 確認が必要な行（読みにくい文字・桁の違い・価格なし）が、必ず 1 つずつ入る */
const PAGES: readonly ReadPage[] = [
  {
    isTaxIncluded: true,
    problem: null,
    items: [
      item('前菜', '枝豆', 380),
      item('前菜', 'ポテトサラダ', 480, { description: '燻製の卵をのせて' }),
      item('前菜', '冷やしトマト', 420),
      item('前菜', '本日の小鉢', null),
      item('焼き物', '鶏もも炭火焼き', 880),
      item('焼き物', '銀だらの西京焼き', 980, { isNameUnsure: true }),
      item('焼き物', '厚切りベーコン', 7800),
      item('焼き物', '焼き野菜の盛り合わせ', 780),
      item('お造り', '本日のお造り', null, { priceNote: '時価' }),
    ],
  },
  {
    isTaxIncluded: true,
    problem: null,
    items: [
      item('ドリンク', '生ビール（中）', 580, { isAlcohol: true }),
      item('ドリンク', 'ハイボール', 480, { isAlcohol: true }),
      item('ドリンク', '自家製レモンサワー', 520, {
        isAlcohol: true,
        isPriceUnsure: true,
      }),
      item('ドリンク', 'ウーロン茶', 320),
      item('ドリンク', 'ジンジャーエール', 350),
    ],
  },
];

/** 接続先が無い環境（手元・試験・開発）で使う。通信しない */
export class SampleMenuAssistant extends MenuAssistant {
  readonly isSample = true;

  readMenu(_jpeg: Buffer, page: number): Promise<ReadPage> {
    return Promise.resolve(PAGES[page % PAGES.length]);
  }

  translate(
    texts: readonly SourceText[],
    languages: readonly MenuLanguage[],
  ): Promise<Translations[]> {
    const sample = (text: string, language: MenuLanguage) =>
      `[${language.toUpperCase()}] ${text}`;
    return Promise.resolve(
      texts.map(({ name, description }) =>
        Object.fromEntries(
          languages.map((language) => [
            language,
            {
              name: sample(name, language),
              ...(description
                ? { description: sample(description, language) }
                : {}),
            },
          ]),
        ),
      ),
    );
  }
}
