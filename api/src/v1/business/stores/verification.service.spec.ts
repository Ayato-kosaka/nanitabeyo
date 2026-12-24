import { hasMark } from './verification.service';

// #2194 公式サイトの確認用コード。本文は店の人でなくても書けることがある（口コミ・掲示板）
describe('hasMark', () => {
  const tag = '<meta name="nanitabeyo-store" content="abc123">';
  it.each([
    ['head の中', `<html><head><title>灯り</title>${tag}</head><body></body>`],
    [
      '属性の順と引用符が違う',
      `<head><META content='abc123' name=nanitabeyo-store></head>`,
    ],
    ['閉じの head が無い', `<head>${tag}<body>`],
  ])('%s なら認める', (_, html) => {
    expect(hasMark(html, 'abc123')).toBe(true);
  });
  it.each([
    ['本文に書いてある', `<head></head><body>${tag}</body>`],
    ['文字だけ', '<head><title>abc123</title></head>'],
    ['コードが違う', `<head>${tag.replace('abc123', 'zzz999')}</head>`],
    [
      '別の名前の meta',
      '<head><meta name="description" content="abc123"></head>',
    ],
  ])('%s なら認めない', (_, html) => {
    expect(hasMark(html, 'abc123')).toBe(false);
  });
});
