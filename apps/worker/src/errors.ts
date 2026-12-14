/**
 * HTTP status classification shared by the LinkedIn client, the media pipeline
 * and the scheduler: which failures are worth retrying later (timeouts, rate
 * limits, server errors) and which are permanent rejections (other 4xx).
 */
export function isTransientHttpStatus(status: number): boolean {
  return status === 408 || status === 425 || status === 429 || status >= 500;
}
