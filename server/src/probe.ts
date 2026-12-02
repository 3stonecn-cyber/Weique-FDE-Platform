// 轻量连通性延迟探测：不登录、不重试、不做业务校验。
// 任何 HTTP 响应（含 401/404/错误页）都算“可达”；网络错误/超时返回 null。
// 用于工作台环境健康面板，避免页面加载被慢接口拖住。
export async function probeLatency(url: string, timeoutMs = 3000): Promise<number | null> {
  const base = String(url ?? '').trim().replace(/\/+$/, '');
  if (!base) return null;
  const start = Date.now();
  try {
    await fetch(base, { method: 'GET', signal: AbortSignal.timeout(timeoutMs), redirect: 'follow' });
    return Date.now() - start;
  } catch {
    return null;
  }
}
