import type { BusinessTransaction } from '../../core/business';
import { GuestAvailability } from './guest-availability';
import { GuestStores } from './guest-stores';

/** 店のページは、店向けの表をまだ作っていない DB でも開く。予約の口がそれを壊さないこと */
it('店向けの表が無い DB では、表を読みに行かずに «受けていない» を返す', async () => {
  const db = { $queryRaw: jest.fn().mockResolvedValue([]) };
  const transaction = { db } as unknown as BusinessTransaction;
  const stores = new GuestStores(transaction);
  const availability = new GuestAvailability(transaction, {} as never, stores);
  await expect(availability.summary('shokudo', {})).resolves.toEqual({
    state: 'off',
  });
  await expect(stores.get('shokudo')).rejects.toMatchObject({ status: 404 });
  expect(db.$queryRaw).toHaveBeenCalledTimes(2);
});
