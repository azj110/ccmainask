import { AsyncLocalStorage } from "node:async_hooks";

/** Populated only from the separate, trusted Lambda context argument. */
export const invocationDeadline = new AsyncLocalStorage<number>();
export const requestWork = new AsyncLocalStorage<{
  deadline: number;
  signal: AbortSignal;
}>();
export class RequestDeadlineError extends Error {
  constructor() {
    super("Request timeout: deadline exceeded");
  }
}
export function checkRequest(): number {
  const work = requestWork.getStore();
  const left =
    Math.min(
      work?.deadline ?? Infinity,
      invocationDeadline.getStore() ?? Infinity,
    ) - Date.now();
  if (work?.signal.aborted || left <= 0) throw new RequestDeadlineError();
  return left;
}
export function requestSignal(signal?: AbortSignal): AbortSignal | undefined {
  const parent = requestWork.getStore()?.signal;
  return parent && signal
    ? AbortSignal.any([parent, signal])
    : (parent ?? signal);
}
/** Factory (not an already-started promise): refuse new work after cancellation. */
export async function requestWait<T>(start: () => Promise<T>): Promise<T> {
  checkRequest();
  const signal = requestWork.getStore()?.signal;
  let stop: (() => void) | undefined;
  try {
    const stopped = new Promise<never>((_, reject) => {
      stop = () => reject(new RequestDeadlineError());
      signal?.addEventListener("abort", stop, { once: true });
    });
    const result = await Promise.race([start(), stopped]);
    checkRequest();
    return result;
  } finally {
    if (stop) signal?.removeEventListener("abort", stop);
  }
}
/** One request-local cancellation scope. Children never cancel siblings/parents. */
export async function withRequestWork<T>(
  deadline: number,
  start: () => Promise<T>,
  signal?: AbortSignal,
): Promise<T> {
  deadline = Math.min(
    deadline,
    requestWork.getStore()?.deadline ?? Infinity,
    invocationDeadline.getStore() ?? Infinity,
  );
  const controller = new AbortController();
  const parent = requestSignal(signal);
  const abort = () => controller.abort();
  parent?.addEventListener("abort", abort, { once: true });
  if (parent?.aborted || deadline <= Date.now()) abort();
  let timer: ReturnType<typeof setTimeout> | undefined;
  const expire = () => {
    const left = deadline - Date.now();
    if (left <= 0) abort();
    else timer = setTimeout(expire, left);
  };
  if (Number.isFinite(deadline) && !controller.signal.aborted) expire();
  try {
    return await requestWork.run({ deadline, signal: controller.signal }, () =>
      requestWait(start),
    );
  } finally {
    clearTimeout(timer);
    parent?.removeEventListener("abort", abort);
    controller.abort();
  }
}
