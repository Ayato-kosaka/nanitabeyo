import { ClaudeService } from './claude.service';

/**
 * 海外の地点の提案が、提供の終わったモデルを呼んで 0 件になっていた。
 * いまのモデルが 400 で断る項目（temperature など）を送らないことも確かめる。
 */
const item = (n: number) => ({
  category: `料理${n}`,
  topicTitle: `今夜は料理${n}`,
  reason: 'あたたかい一皿です',
});

function setup(content: unknown[]) {
  const callClaudeAPI = jest.fn().mockResolvedValue({
    id: 'msg_1',
    model: 'claude-haiku-5-5',
    stop_reason: 'tool_use',
    content,
    usage: { input_tokens: 1, output_tokens: 1 },
  });
  const createPromptUsage = jest.fn().mockResolvedValue(undefined);
  const logger = { debug: jest.fn(), error: jest.fn(), warn: jest.fn() };
  const service = new ClaudeService(
    {
      getPromptForPurpose: jest.fn().mockResolvedValue({
        family: { id: 'f' },
        variant: { id: 'v', prompt_text: 'suggest' },
      }),
      createPromptUsage,
    } as never,
    { callClaudeAPI } as never,
    { get: jest.fn().mockReturnValue('id') } as never,
    logger as never,
  );
  return { service, callClaudeAPI, createPromptUsage };
}

const toolUse = {
  type: 'tool_use',
  id: 't',
  name: 'generate_dish_category_recommendations',
  input: { items: Array.from({ length: 10 }, (_, i) => item(i)) },
};

describe('ClaudeService', () => {
  it('いまのモデルが断る項目を送らない', async () => {
    const { service, callClaudeAPI, createPromptUsage } = setup([toolUse]);
    await service.generateDishCategoryRecommendations({
      address: 'Paris',
      languageTag: 'ja-JP',
    });

    const payload = callClaudeAPI.mock.calls[0][0];
    expect(payload.model).toBe('claude-haiku-5-5');
    for (const key of ['temperature', 'top_p', 'top_k', 'thinking'])
      expect(payload).not.toHaveProperty(key);
    // 最後が assistant のメッセージだと 400 になる
    expect(payload.messages.at(-1).role).toBe('user');
    expect(createPromptUsage.mock.calls[0][0].llm_model).toBe(payload.model);
  });

  it('thinking ブロックが先に来ても、tool_use の結果を読む', async () => {
    const { service } = setup([
      { type: 'thinking', thinking: '', signature: 's' },
      toolUse,
    ]);
    const items = await service.generateDishCategoryRecommendations({
      address: 'Paris',
      languageTag: 'ja-JP',
    });
    expect(items).toHaveLength(10);
  });
});
