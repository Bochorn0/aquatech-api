/** last_time_active llega en segundos o en milisegundos, según quién lo guardó. */
export function lastActiveMs(value) {
  const n = Number(value);
  if (!Number.isFinite(n) || n <= 0) return 0;
  return n < 1e12 ? n * 1000 : n;
}

/** El controlador manda MQTT cada 5 minutos. 7 minutos cubre un envío atrasado. */
export const CONTROLLER_ONLINE_MS = 7 * 60 * 1000;

export function isOnlineByLastActive(last, thresholdMs = CONTROLLER_ONLINE_MS, fallback = false) {
  const at = lastActiveMs(last);
  if (!at) return Boolean(fallback);
  return Date.now() - at <= thresholdMs;
}
