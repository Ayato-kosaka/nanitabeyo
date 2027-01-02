import type { AppLoggerService } from '../../../../core/logger/logger.service';

jest.mock('src/core/config/env', () => ({ env: { API_NODE_ENV: 'test' } }));

import { chooseAssistant } from './choose-assistant';
import { ClaudeMenuAssistant } from './claude-menu-assistant';

const calls: unknown[][] = [];
const logger = {
  log: (...args: unknown[]) => calls.push(args),
  warn: (...args: unknown[]) => calls.push(args),
} as unknown as AppLoggerService;

/** 相手の返事だけを差し替える。依頼の中身は `sent` で見る */
function assistantWith(reply: unknown, stop_reason = 'end_turn') {
  const assistant = new ClaudeMenuAssistant('sk-ant-test', logger);
  const stream = jest.fn((_request: Record<string, unknown>) => ({
    finalMessage: () =>
      Promise.resolve({
        stop_reason,
        usage: { input_tokens: 10, output_tokens: 20 },
        content: [
          { type: 'thinking', thinking: '' },
          { type: 'text', text: JSON.stringify(reply) },
        ],
      }),
  }));
  Object.assign(assistant, { client: { messages: { stream } } });
  return { assistant, sent: () => stream.mock.calls[0][0] };
}
const row = {
  section: '焼き物',
  name: ' つくね ',
  description: '',
  price: 220,
  price_with_tax: null,
  lunch_price: null,
  served_only: null,
  price_note: null,
  is_alcohol: false,
  name_unsure: false,
  price_unsure: true,
};

describe('接続先の選び方', () => {
  const choose = (API_NODE_ENV: string, CLAUDE_API_KEY: string) =>
    chooseAssistant({ API_NODE_ENV, CLAUDE_API_KEY }, logger);

  it('鍵があれば本物、無ければ見本', () => {
    expect(choose('development', 'sk-ant-x')).toBeInstanceOf(
      ClaudeMenuAssistant,
    );
    expect(choose('development', 'unused').isSample).toBe(true);
  });
  it('鍵の無い本番では、見本を返さずに断る', async () => {
    const assistant = choose('production', '');
    expect(assistant.isSample).toBe(false);
    await expect(assistant.readMenu(Buffer.from(''), 0)).rejects.toMatchObject({
      code: 'NOT_CONFIGURED',
    });
  });
});

describe('読み取りの返事', () => {
  beforeEach(() => calls.splice(0));

  it('余分な空白を除き、入れられない価格は «価格なし» にする', async () => {
    const { assistant, sent } = assistantWith({
      tax_label: 'excluded',
      problem: null,
      items: [
        row,
        { ...row, name: 'だし巻き', price: 99_999_999 },
        { ...row, name: '刺身', lunch_price: 180, served_only: 'dinner' },
        { ...row, name: '  ' },
      ],
    });
    const page = await assistant.readMenu(Buffer.from('jpeg'));
    expect(page.isTaxIncluded).toBe(false);
    expect(
      page.items.map((item) => [
        item.name,
        item.price,
        item.lunchPrice,
        item.servingSlots,
      ]),
    ).toEqual([
      ['つくね', 220, null, []],
      ['だし巻き', null, null, []],
      ['刺身', 220, 180, ['dinner']],
    ]);
    expect(page.items[0]).toMatchObject({
      description: null,
      isPriceUnsure: true,
    });
    expect(sent()).toMatchObject({ model: 'claude-haiku-5-5' });
  });

  it.each(['max_tokens', 'refusal'])(
    '途中で終わった返事（%s）は使わず、失敗にする',
    async (reason) => {
      const { assistant } = assistantWith(
        { tax_label: null, problem: null, items: [] },
        reason,
      );
      await expect(
        assistant.readMenu(Buffer.from('jpeg')),
      ).rejects.toMatchObject({ code: 'SERVICE_UNAVAILABLE' });
    },
  );

  it('写真の中身と読み取った文字を、記録に残さない', async () => {
    const { assistant } = assistantWith({
      tax_label: null,
      problem: null,
      items: [row],
    });
    await assistant.readMenu(Buffer.from('jpeg'));
    const recorded = JSON.stringify(calls);
    expect(recorded).toContain('read_menu');
    expect(recorded).not.toMatch(/つくね|焼き物|anBlZw/);
  });
});

describe('翻訳の返事', () => {
  it('番号で原文と合わせる。順が違っても、抜けていても、ほかの料理の訳を入れない', async () => {
    const { assistant } = assistantWith({
      items: [
        { index: 2, en: { name: 'C', description: 'about C' } },
        { index: 0, en: { name: 'A', description: null } },
        { index: 9, en: { name: 'X', description: null } },
      ],
    });
    expect(
      await assistant.translate(
        ['あ', 'い', 'う'].map((name) => ({ name, description: null })),
        ['en'],
      ),
    ).toEqual([
      { en: { name: 'A' } },
      {},
      { en: { name: 'C', description: 'about C' } },
    ]);
  });
});
