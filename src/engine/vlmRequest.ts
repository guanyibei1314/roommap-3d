import type { VlmConfig } from '../types';
import { QUOTA_USED_UP } from '../../shared/vlmGuards.js';

/** The free cloud allowance is gone for today; asking again is pointless. */
export class QuotaUsedUpError extends Error {}

export function isCloudVlmConfigured(vlm: VlmConfig): boolean {
  return vlm.enabled && (vlm.provider === 'builtin' || Boolean(vlm.apiKey.trim()));
}

/**
 * Calls the VLM endpoint. Always throws an Error with a user-readable message on failure,
 * including timeouts, so a hung request can neither stall the scan nor pass as "no objects".
 */
export async function requestVlm(
  vlm: VlmConfig,
  payload: Record<string, unknown>,
  timeoutMs = 45000
): Promise<any> {
  let resp: Response;
  try {
    resp = await fetch('/api/vlm-identify', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        ...payload,
        provider: vlm.provider,
        apiKey: vlm.apiKey.trim(),
        baseUrl: vlm.baseUrl,
        model: vlm.model,
      }),
      signal: AbortSignal.timeout(timeoutMs),
    });
  } catch (err) {
    const timedOut = err instanceof Error && err.name === 'TimeoutError';
    throw new Error(timedOut ? '识别服务响应超时' : '无法连接识别服务，请检查网络');
  }

  const data = await resp.json().catch(() => null);
  if (!resp.ok) {
    const detail = typeof data?.error === 'string' ? data.error.trim() : '';
    if (data?.code === QUOTA_USED_UP) throw new QuotaUsedUpError(detail);
    throw new Error(detail || `识别服务返回 HTTP ${resp.status}`);
  }
  if (!data || typeof data !== 'object') throw new Error('识别服务返回了无效数据');
  return data;
}
