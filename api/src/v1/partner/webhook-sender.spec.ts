import { signWebhook } from './webhook-sender';

describe('通知の署名', () => {
  it('公開の文書の計算例と同じ値になる（模擬の POS も同じ例で検証している）', () => {
    expect(
      signWebhook(
        'whsec_MDEyMzQ1Njc4OWFiY2RlZjAxMjM0NTY3ODlhYmNkZWY=',
        'evt_01',
        1798279200,
        '{"id":"evt_01","type":"reservation.changed"}',
      ),
    ).toBe('v1,V28emA8LIW2bza/JC8JOmgH8Ixy05YQt6OOgOLLwoMw=');
  });
});
