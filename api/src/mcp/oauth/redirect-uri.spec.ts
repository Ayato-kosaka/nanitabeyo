import { isRegisteredRedirect, isUsableRedirectUri } from './redirect-uri';

describe('戻り先の URL', () => {
  it.each([
    ['https://claude.ai/api/mcp/auth_callback', true],
    ['http://localhost:33418/callback', true],
    ['http://127.0.0.1/callback', true],
    ['http://[::1]:8080/callback', true],
    ['http://example.com/callback', false],
    ['http://localhost.example.com/callback', false],
    ['https://user:pass@example.com/', false],
    ['https://example.com/#fragment', false],
    ['javascript:alert(1)', false],
    ['myapp://callback', false],
    ['not a url', false],
  ])('%s を登録できるか: %s', (uri, expected) => {
    expect(isUsableRedirectUri(uri)).toBe(expected);
  });

  it.each([
    ['https://a.example/cb', true],
    ['https://a.example/cb/', false],
    ['https://a.example/cb?x=1', false],
    ['https://A.example/cb', false],
    ['https://a.example:444/cb', false],
    // 端末の中のプログラムだけは、ポートの違いを認める
    ['http://localhost:50000/callback', true],
    ['http://localhost:50000/other', false],
    ['http://127.0.0.1:50000/callback', false],
  ])('%s が登録済みの戻り先と一致するか: %s', (uri, expected) => {
    const registered = ['https://a.example/cb', 'http://localhost/callback'];
    expect(isRegisteredRedirect(uri, registered)).toBe(expected);
  });
});
