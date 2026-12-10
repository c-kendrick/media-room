const dateFormat = new Intl.DateTimeFormat('en-GB', {
  day: 'numeric',
  month: 'long',
  year: 'numeric',
  timeZone: 'UTC',
});

export function normalizeLoggedDate(value) {
  if (typeof value !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(value) || value.startsWith('0000')) return null;
  const date = new Date(value + 'T00:00:00Z');
  return Number.isFinite(date.getTime()) && date.toISOString().slice(0, 10) === value ? value : null;
}

export function formatLoggedDate(value) {
  const date = normalizeLoggedDate(value);
  return date ? dateFormat.format(new Date(date + 'T00:00:00Z')) : '';
}

export function todayLoggedDate(now = new Date()) {
  const year = String(now.getFullYear()).padStart(4, '0');
  const month = String(now.getMonth() + 1).padStart(2, '0');
  const day = String(now.getDate()).padStart(2, '0');
  return `${year}-${month}-${day}`;
}

export function parseLoggedDateInput(value) {
  const text = value.trim();
  const dayFirst = /^(\d{1,2})\/(\d{1,2})\/(\d{4})$/.exec(text);
  if (!dayFirst) return normalizeLoggedDate(text);
  const [, day, month, year] = dayFirst;
  return normalizeLoggedDate(`${year}-${month.padStart(2, '0')}-${day.padStart(2, '0')}`);
}
