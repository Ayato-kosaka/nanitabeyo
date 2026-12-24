import { createDemoDays } from '@shared/domain/ledger/demo';
import { inventoryOf } from './inventory';

const NOW = Date.parse('2027-01-10T02:00:00Z');
const [today, tomorrow] = createDemoDays(
  { serviceDate: '2027-01-10', nowMs: NOW, timeZone: 'Asia/Tokyo' },
  0,
  1,
);
const options = { nowMs: NOW, externalIds: new Map<string, string>() };

describe('サイトに出す在庫', () => {
  it('ネットの受付を止めると、サイトも満席になる', () => {
    const open = inventoryOf(tomorrow, options);
    expect(open.isClosed).toBe(false);
    const paused = {
      ...tomorrow,
      settings: {
        ...tomorrow.settings,
        webPausedUntilMs: NOW + 86_400_000 * 3,
      },
    };
    const slots = inventoryOf(paused, options).seatTypes.flatMap(
      (seatType) => seatType.slots,
    );
    expect(slots.filter(({ remaining }) => remaining > 0)).toEqual([]);
  });

  it('自分のページで受けていない店でも、サイトには売れる', () => {
    const off = {
      ...tomorrow,
      settings: { ...tomorrow.settings, webEnabled: false },
    };
    expect(inventoryOf(off, options)).toEqual(inventoryOf(tomorrow, options));
  });

  it('過ぎた時刻は売らず、受けられる人数は席の種類ごとに違う', () => {
    const { seatTypes } = inventoryOf(today, {
      ...options,
      nowMs: NOW + 6 * 3_600_000,
    });
    const sellable = seatTypes.flatMap(({ slots }) =>
      slots.filter(({ remaining }) => remaining > 0),
    );
    for (const slot of sellable) {
      expect(slot.startMs).toBeGreaterThan(NOW + 6 * 3_600_000);
      expect(slot.minParty).toBeLessThanOrEqual(slot.maxParty);
    }
    const largest = inventoryOf(tomorrow, options).seatTypes.map(({ slots }) =>
      Math.max(...slots.map(({ maxParty }) => maxParty)),
    );
    expect(new Set(largest).size).toBeGreaterThan(1);
  });
});
