/** JSON 安全解析：解析失败返回 fallback（保证调用方不用 try/catch） */
export function safeJson<T = unknown>(s: string | null | undefined, fallback: T = null as T): T {
  if (!s) return fallback;
  try { return JSON.parse(s) as T; } catch { return fallback; }
}
