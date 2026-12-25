const STORAGE_PREFIX = 'media-room:shelf-match-refresh';
const CLOCK_SKEW_MS = 5_000;
const RESUME_MAX_AGE_MS = 24 * 60 * 60 * 1000;
const memoryFallback = new Map();
const userClearEpoch = new Map();

function decodeBase64Url(segment) {
  if (typeof segment !== 'string' || !segment) return null;
  const normalized = segment.replace(/-/g, '+').replace(/_/g, '/');
  const padded = normalized + '='.repeat((4 - (normalized.length % 4)) % 4);
  if (typeof atob === 'function') return atob(padded);
  return Buffer.from(padded, 'base64').toString('utf8');
}

function parseJwtPayload(accessToken) {
  if (typeof accessToken !== 'string') return null;
  const parts = accessToken.split('.');
  if (parts.length < 2) return null;
  try {
    const decoded = decodeBase64Url(parts[1]);
    return decoded ? JSON.parse(decoded) : null;
  } catch {
    return null;
  }
}

function resolveStorage(storage) {
  if (storage !== undefined) return storage;
  try {
    return typeof sessionStorage !== 'undefined' ? sessionStorage : null;
  } catch {
    return null;
  }
}

function userIdFromScopeKey(scopeKey) {
  if (typeof scopeKey !== 'string' || !scopeKey.startsWith(STORAGE_PREFIX + ':')) return null;
  const rest = scopeKey.slice(STORAGE_PREFIX.length + 1);
  const sep = rest.indexOf(':');
  return sep > 0 ? rest.slice(0, sep) : null;
}

export function shelfMatchResumeKey({ userId, accessToken, clubId } = {}) {
  if (!clubId) return null;
  const payload = parseJwtPayload(accessToken);
  const resolvedUserId = userId || payload?.sub || null;
  if (!resolvedUserId) return null;
  const sessionId = payload?.session_id || 'session';
  return [STORAGE_PREFIX, resolvedUserId, sessionId, clubId].join(':');
}

export function readShelfMatchResume(scopeKey, storage, now = Date.now()) {
  if (!scopeKey) return null;
  const resolved = resolveStorage(storage);
  let raw = null;
  try {
    raw = memoryFallback.get(scopeKey) ?? resolved?.getItem(scopeKey) ?? null;
  } catch {
    raw = memoryFallback.get(scopeKey) ?? null;
  }
  if (!raw) return null;
  try {
    const parsed = JSON.parse(raw);
    const startedMs = typeof parsed?.startedAt === 'string' ? Date.parse(parsed.startedAt) : Number.NaN;
    if (!Number.isFinite(startedMs) || startedMs > now + CLOCK_SKEW_MS || now - startedMs > RESUME_MAX_AGE_MS) {
      clearShelfMatchResume(scopeKey, storage);
      return null;
    }
    const checked = Number.isInteger(parsed.checked) && parsed.checked >= 0 ? parsed.checked : 0;
    const error = typeof parsed.error === 'string' && parsed.error ? parsed.error : null;
    return { startedAt: parsed.startedAt, checked, error };
  } catch {
    clearShelfMatchResume(scopeKey, storage);
    return null;
  }
}

export function writeShelfMatchResume(scopeKey, state, storage) {
  if (!scopeKey || typeof state?.startedAt !== 'string' || !state.startedAt) return;
  const payload = JSON.stringify({
    startedAt: state.startedAt,
    checked: Math.max(0, Math.floor(Number(state.checked) || 0)),
    error: typeof state.error === 'string' && state.error ? state.error : null,
  });
  const resolved = resolveStorage(storage);
  if (resolved) {
    try {
      resolved.setItem(scopeKey, payload);
      memoryFallback.delete(scopeKey);
      return;
    } catch {
      // Fall back to in-memory storage when sessionStorage is unavailable.
    }
  }
  memoryFallback.set(scopeKey, payload);
}

export function clearShelfMatchResume(scopeKey, storage) {
  if (!scopeKey) return;
  memoryFallback.delete(scopeKey);
  const resolved = resolveStorage(storage);
  if (resolved) {
    try {
      resolved.removeItem(scopeKey);
    } catch {
      // Ignore storage removal errors.
    }
  }
}

export function clearShelfMatchResumeForUser(userId, storage) {
  if (!userId) return;
  userClearEpoch.set(userId, (userClearEpoch.get(userId) || 0) + 1);
  const prefix = `${STORAGE_PREFIX}:${userId}:`;
  for (const key of [...memoryFallback.keys()]) {
    if (key.startsWith(prefix)) memoryFallback.delete(key);
  }
  const resolved = resolveStorage(storage);
  if (resolved) {
    try {
      const keysToRemove = [];
      for (let index = 0; index < resolved.length; index += 1) {
        const key = resolved.key(index);
        if (typeof key === 'string' && key.startsWith(prefix)) keysToRemove.push(key);
      }
      for (const key of keysToRemove) resolved.removeItem(key);
    } catch {
      // Ignore storage enumeration errors.
    }
  }
}

export function formatShelfMatchResumeStatus(saved) {
  if (!saved?.startedAt) return '';
  const progress = saved.checked > 0 ? `${saved.checked} catalogue entries checked. ` : '';
  const error = saved.error ? `${saved.error} ` : '';
  return `${progress}${error}Select Refresh Shelf Matches to resume.`;
}

export async function runShelfMatchRefresh({
  scopeKey,
  clubId,
  accessToken,
  fetchBatch,
  storage,
  isActive = () => true,
  onStatus,
  now = () => Date.now(),
}) {
  const userId = userIdFromScopeKey(scopeKey);
  const startEpoch = userId ? (userClearEpoch.get(userId) || 0) : 0;
  const userCleared = () => Boolean(userId && (userClearEpoch.get(userId) || 0) !== startEpoch);

  const existing = readShelfMatchResume(scopeKey, storage, now());
  let startedAt = existing?.startedAt ?? null;
  let checked = existing?.checked ?? 0;
  let afterKey = null;
  const visitedKeys = new Set();
  let sessionChecked = 0;

  if (isActive()) {
    onStatus?.(checked > 0 ? `${checked} catalogue entries checked. Resuming…` : 'Checking the club catalogue…');
  }

  try {
    let more = true;
    while (more) {
      const batch = await fetchBatch(accessToken, clubId, {
        startedAt: startedAt ?? undefined,
        afterKey,
      });
      const batchChecked = Math.max(0, Math.floor(Number(batch?.checked || 0)));
      const failed = Math.max(0, Math.floor(Number(batch?.failed || 0)));
      if (typeof batch?.startedAt === 'string' && batch.startedAt) startedAt = batch.startedAt;
      checked += batchChecked;
      sessionChecked += batchChecked;

      const failedRun = Boolean(batch?.interrupted || failed > 0);
      if (failedRun) {
        const message = batch?.error || (batch?.failureStage === 'tmdb_unavailable'
          ? 'TMDB is temporarily unavailable.'
          : 'Some shelf matches could not be synced.');
        if (startedAt && !userCleared()) {
          writeShelfMatchResume(scopeKey, { startedAt, checked, error: message }, storage);
        }
        const status = `${checked > 0 ? `${checked} catalogue entries checked. ` : ''}${message} Select Refresh Shelf Matches to resume.`;
        if (isActive()) onStatus?.(status);
        return {
          completed: false,
          cancelled: !isActive(),
          checked,
          sessionChecked,
          startedAt,
          error: message,
          status,
        };
      }

      more = Boolean(batch?.more);
      if (!more) {
        if (!userCleared()) clearShelfMatchResume(scopeKey, storage);
        const status = checked
          ? `${checked} catalogue entries checked. Matches are ready.`
          : 'Shelf matches are up to date.';
        if (isActive()) onStatus?.(status);
        return {
          completed: true,
          cancelled: false,
          checked,
          sessionChecked,
          startedAt: null,
          error: null,
          status,
        };
      }

      if (startedAt && !userCleared()) {
        writeShelfMatchResume(scopeKey, { startedAt, checked, error: null }, storage);
      }

      if (!isActive()) {
        const status = formatShelfMatchResumeStatus({ startedAt, checked, error: null });
        return {
          completed: false,
          cancelled: true,
          checked,
          sessionChecked,
          startedAt,
          error: null,
          status,
        };
      }

      onStatus?.(`${checked} catalogue entries checked.`);
      afterKey = batch?.afterKey ?? null;
      if (!afterKey || visitedKeys.has(afterKey)) throw new Error('Shelf Matches could not advance to the next batch.');
      visitedKeys.add(afterKey);
    }
  } catch (error) {
    const message = error?.message || 'Some shelf matches could not be synced.';
    if (startedAt && !userCleared()) {
      writeShelfMatchResume(scopeKey, { startedAt, checked, error: message }, storage);
    }
    const status = `${checked > 0 ? `${checked} catalogue entries checked. ` : ''}${message} Select Refresh Shelf Matches to resume.`;
    if (isActive()) onStatus?.(status);
    return {
      completed: false,
      cancelled: !isActive(),
      checked,
      sessionChecked,
      startedAt,
      error: message,
      status,
    };
  }
}
