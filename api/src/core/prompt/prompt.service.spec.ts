import type { StaticMasterService } from '../static-master/static-master.service';
import { PromptService } from './prompt.service';

const PURPOSE = 'dish_category_recommendations';

const setup = (masters: Record<string, object[]>) => {
  const logger = { debug: jest.fn(), warn: jest.fn(), error: jest.fn() };
  const service = new PromptService(
    {
      getStaticMaster: (table: string) => Promise.resolve(masters[table]),
    } as unknown as StaticMasterService,
    {} as never,
    {} as never,
    logger as never,
  );
  return { service, logger };
};

describe('PromptService', () => {
  afterEach(() => jest.restoreAllMocks());

  it('一番大きい番号のバリアントを使う', async () => {
    const { service } = setup({
      prompt_families: [{ id: 'f', purpose: PURPOSE, weight: 1 }],
      prompt_variants: [
        { id: 'v1', family_id: 'f', variant_number: 1 },
        { id: 'v3', family_id: 'f', variant_number: 3 },
        { id: 'v2', family_id: 'f', variant_number: 2 },
      ],
    });
    expect((await service.getPromptForPurpose(PURPOSE))?.variant.id).toBe('v3');
  });

  it('バリアントをまだ足していないファミリーは選ばない', async () => {
    const { service, logger } = setup({
      prompt_families: [
        { id: 'new', purpose: PURPOSE, weight: 1000 },
        { id: 'current', purpose: PURPOSE, weight: 1 },
        { id: 'paused', purpose: PURPOSE, weight: 0 },
      ],
      prompt_variants: [
        { id: 'v', family_id: 'current', variant_number: 1 },
        { id: 'p', family_id: 'paused', variant_number: 1 },
      ],
    });
    jest.spyOn(Math, 'random').mockReturnValue(0);
    expect((await service.getPromptForPurpose(PURPOSE))?.family.id).toBe(
      'current',
    );
    expect(logger.warn).not.toHaveBeenCalled();
  });
});
