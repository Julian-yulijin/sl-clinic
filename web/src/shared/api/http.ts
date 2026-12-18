import type {
  Clip,
  Created,
  Health,
  ReviewContext,
  InferenceHealth,
  SessionCredential,
  Joined,
  Review,
  Snapshot,
} from './types';

// The private proxy authenticates the team using HTTP Basic on Authorization.
const sessionHeader =
  import.meta.env.VITE_CLINIC_PRIVATE === '1' ? 'X-Clinic-Token' : 'Authorization';

async function request<T>(path: string, token?: string, body?: unknown): Promise<T> {
  const response = await fetch(path, {
    method: body === undefined ? 'GET' : 'POST',
    headers: {
      ...(token ? { [sessionHeader]: `Bearer ${token}` } : {}),
      ...(body === undefined ? {} : { 'Content-Type': 'application/json' }),
    },
    ...(body === undefined ? {} : { body: JSON.stringify(body) }),
  });
  const text = await response.text();
  let data: unknown = null;
  if (text) {
    try {
      data = JSON.parse(text);
    } catch {
      data = null;
    }
  }
  if (!response.ok) {
    const detail =
      data && typeof data === 'object' && 'detail' in data && typeof data.detail === 'string'
        ? data.detail
        : `请求失败（${response.status}）`;
    throw new Error(detail);
  }
  if (data === null) throw new Error('服务返回空响应，请确认后端已启动');
  return data as T;
}
export const createSession = () => request<Created>('/api/sessions', undefined, {});
export const getHealth = () => request<Health>('/api/health');
export const joinSession = (pairToken: string) =>
  request<Joined>('/api/sessions/join', undefined, { pairToken });
export const getSnapshot = (sessionId: string, token: string) =>
  request<Snapshot>(`/api/sessions/${sessionId}`, token);
export const reviewClip = (clipId: string, token: string, body: Review) =>
  request<Clip>(`/api/clips/${clipId}/review`, token, body);

export const getInferenceHealth = () => request<InferenceHealth>('/api/inference/health');
export const saveContext = (s: SessionCredential, body: ReviewContext) =>
  request<ReviewContext>('/api/sessions/' + s.sessionId + '/context', s.token, body);
function clipPath(clip: Pick<Clip, 'sessionId' | 'clipId'>) {
  return '/api/sessions/' + clip.sessionId + '/clips/' + clip.clipId;
}
export const retryClip = (clip: Clip, token: string) =>
  request<Clip>(clipPath(clip) + '/retry', token, { version: clip.version });
export async function getRecording(
  clip: Pick<Clip, 'sessionId' | 'clipId'>,
  token: string,
  signal: AbortSignal,
) {
  const response = await fetch(clipPath(clip) + '/video', {
    signal,
    cache: 'no-store',
    redirect: 'error',
    headers: { [sessionHeader]: 'Bearer ' + token },
  });
  if (!response.ok || !response.headers.get('content-type')?.startsWith('video/'))
    throw new Error('无法读取原视频，请检查会话与录制文件');
  return response.blob();
}
