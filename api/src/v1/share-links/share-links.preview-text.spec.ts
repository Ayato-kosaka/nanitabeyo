import { truncatePreviewText } from './share-links.preview-text';

describe('共有カードの文の長さ', () => {
  it('空白をまとめ、上限より長い文だけを切る', () => {
    expect(truncatePreviewText(' 焼き鳥\n と  店 ', 8)).toBe('焼き鳥 と 店');
    expect(truncatePreviewText('あ'.repeat(9), 8)).toBe(`${'あ'.repeat(7)}…`);
  });

  it('上限の位置に絵文字があっても、保存できない半分を残さない（#2391）', () => {
    expect(truncatePreviewText(`${'あ'.repeat(6)}🍢🍢`, 8)).toBe(
      `${'あ'.repeat(6)}…`,
    );
  });
});
