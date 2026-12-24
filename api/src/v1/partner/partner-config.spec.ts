import { readPartnerConfig } from './partner-config';

const app = {
  defaults: { linking: { earlyMinutes: 30 }, limits: { perSecond: 5 } },
  webhook_url: 'https://pos.example.com/hook',
  embed_origins: ['https://pos.example.com'],
};

describe('接続の設定の重ね方', () => {
  it('何も無ければ既定の値になる', () => {
    const config = readPartnerConfig(null, null);
    expect(config.linking).toEqual({ earlyMinutes: 60, lateMinutes: 90 });
    expect(config.webhook.url).toBeNull();
    expect(config.embed.origins).toEqual([]);
  });

  it('全体の既定・つなぐ相手の既定・店舗の設定の順に、項目ごとに上書きする', () => {
    const config = readPartnerConfig(app, { linking: { lateMinutes: 15 } });
    expect(config.linking).toEqual({ earlyMinutes: 30, lateMinutes: 15 });
    expect(config.limits).toEqual({ perSecond: 5, burst: 30 });
  });

  it('通知の送信先は店舗の設定が優先し、表示を許可するサイトは両方を合わせる', () => {
    expect(readPartnerConfig(app, {}).webhook.url).toBe(app.webhook_url);
    const config = readPartnerConfig(app, {
      webhook: { url: 'https://store.example.com/hook' },
      embed: {
        origins: ['https://store.example.com', 'https://pos.example.com'],
      },
    });
    expect(config.webhook.url).toBe('https://store.example.com/hook');
    expect(config.embed.origins).toEqual([
      'https://pos.example.com',
      'https://store.example.com',
    ]);
  });
});
