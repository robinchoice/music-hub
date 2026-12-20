import { z } from 'zod';

import { toastError } from '$lib/stores/toast.js';
import { demoMode } from '$lib/demo/mode.js';
import { t } from '$lib/i18n/index.js';

const errorAnswer = z.object({ error: z.string(), code: z.string().exactOptional() });

// The last failed calls, newest first. Feedback on the app sends them along.
export const recentErrors: string[] = [];

function noteError(method: string, path: string, status: number | string) {
  recentErrors.unshift(`${method} /api/v1${path.split(/[?#]/, 1)[0]} → ${status}`);
  recentErrors.length = Math.min(recentErrors.length, 5);
}

type FetchOptions = {
  method?: string;
  body?: unknown;
  headers?: Record<string, string>;
  silent?: boolean;
};

export function isApiError(error: unknown) {
  return error instanceof Error && 'status' in error;
}

// The message of an error answer from a plain fetch: validation errors come back as objects, not text
export function errorText(body: unknown, fallback: string) {
  const text = errorAnswer.safeParse(body).data?.error;
  return (text && t().common.apiErrors[text]) ?? text ?? fallback;
}

async function request<T>(path: string, options: FetchOptions = {}): Promise<T> {
  const { method = 'GET', body, headers = {}, silent = false } = options;

  if (demoMode) {
    const { demoRequest } = await import('$lib/demo/backend.js');
    try {
      return await demoRequest<T>(method, path, body);
    } catch (e) {
      if (!silent) toastError((e as Error).message);
      throw e;
    }
  }

  const res = await fetch(`/api/v1${path}`, {
    method,
    headers: {
      'Content-Type': 'application/json',
      ...headers,
    },
    credentials: 'include',
    referrerPolicy: 'origin',
    body: body ? JSON.stringify(body) : null,
  }).catch((err) => {
    noteError(method, path, 'offline');
    throw err;
  });

  if (!res.ok) {
    noteError(method, path, res.status);
    const error = errorAnswer.safeParse(await res.json().catch(() => null)).data;
    // Invalid input comes back as a validation object, a few API messages are still English codes
    const text = typeof error?.error === 'string' ? error.error : null;
    const message = (text && t().common.apiErrors[text]) ?? text ?? (res.status === 400 ? t().common.checkInput : t().common.failed);
    if (!silent) toastError(message);
    throw Object.assign(new Error(message), { status: res.status, code: error?.code });
  }

  return res.json();
}

export async function downloadVersion(id: string, format: 'original' | 'mp3') {
  const query = format === 'mp3' ? '?format=mp3' : '';
  const { url } = await request<{ url: string }>(`/versions/${id}/download-url${query}`);
  const link = document.createElement('a');
  link.href = url;
  link.download = '';
  link.click();
}

export const api = {
  get: <T>(path: string, silent = false) => request<T>(path, { silent }),
  post: <T>(path: string, body?: unknown, silent = false) =>
    request<T>(path, { method: 'POST', body, silent }),
  patch: <T>(path: string, body?: unknown) => request<T>(path, { method: 'PATCH', body }),
  put: <T>(path: string, body?: unknown) => request<T>(path, { method: 'PUT', body }),
  delete: <T>(path: string, body?: unknown) => request<T>(path, { method: 'DELETE', body }),
};
