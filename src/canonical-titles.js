export const DESCRIPTIVE_FIELDS = Object.freeze([
  'title',
  'year',
  'creator',
  'director',
  'description',
  'poster_url',
  'genres',
  'runtime',
]);

export const ENTRY_ONLY_FIELDS = Object.freeze([
  'type',
  'notes',
  'owned',
  'format',
  'platforms',
  'logged_on',
  'status',
  'priority',
  'rating',
  'star_rating',
  'external_ids',
]);

const DESCRIPTIVE_SET = new Set(DESCRIPTIVE_FIELDS);

export const DESCRIPTIVE_FIELD_LABELS = Object.freeze({
  title: 'Title',
  year: 'Year',
  creator: 'Creator',
  director: 'Director',
  description: 'Description',
  poster_url: 'Poster',
  genres: 'Genres',
  runtime: 'Runtime',
});

export function splitMediaChanges(changes = {}) {
  const descriptive = {};
  const entry = {};
  for (const [key, value] of Object.entries(changes || {})) {
    if (DESCRIPTIVE_SET.has(key)) descriptive[key] = value;
    else entry[key] = value;
  }
  return { descriptive, entry };
}

export function hasDescriptiveChanges(changes = {}) {
  return Object.keys(changes || {}).some((key) => DESCRIPTIVE_SET.has(key));
}

export function applyPropagatedMediaUpdate(snapshot, {
  targetItemId,
  updatedItem = null,
  affectedItemIds = null,
  canonicalTitleId = null,
  descriptiveChanges = {},
  entryChanges = null,
} = {}) {
  if (!snapshot || !Array.isArray(snapshot.media)) return snapshot;
  const targetItem = snapshot.media.find((item) => item.database_id === targetItemId);
  const effectiveTitleId = canonicalTitleId ?? updatedItem?.canonical_title_id ?? targetItem?.canonical_title_id ?? null;

  const explicitSiblings = Array.isArray(affectedItemIds) && affectedItemIds.length
    ? new Set(affectedItemIds)
    : null;

  const sharedDescriptive = descriptiveChanges;

  const targetEntry = entryChanges ? { ...entryChanges } : {};
  const timestamp = updatedItem?.updated_at ?? entryChanges?.updated_at ?? descriptiveChanges?.updated_at;
  const hasSharedDescriptive = Object.keys(sharedDescriptive).length > 0;

  let changed = false;
  const media = snapshot.media.map((item) => {
    const isTarget = item.database_id === targetItemId;
    if (isTarget) {
      changed = true;
      return {
        ...item,
        ...targetEntry,
        ...sharedDescriptive,
        ...(updatedItem ? {
          ...updatedItem,
          // Keep UI membership/social/identity fields intact unless returned explicitly.
          item_id: updatedItem.legacy_id || item.item_id,
          database_id: item.database_id,
          lists: item.lists,
          list_positions: item.list_positions,
          interests: item.interests,
          likes: item.likes,
          priorities: item.priorities,
        } : {}),
        ...(timestamp ? { updated_at: timestamp } : {}),
      };
    }

    if (!hasSharedDescriptive || item.contributorId || targetItem?.contributorId) return item;

    const isSibling = explicitSiblings
      ? explicitSiblings.has(item.database_id)
      : Boolean(effectiveTitleId && item.canonical_title_id === effectiveTitleId && item.collection_id === targetItem?.collection_id);

    if (!isSibling) return item;
    changed = true;
    return {
      ...item,
      ...sharedDescriptive,
      ...(timestamp ? { updated_at: timestamp } : {}),
    };
  });

  return changed ? { ...snapshot, media } : snapshot;
}

export function collectInvalidatedLibraryIds(snapshot, affectedLibraryIds = [], affectedItemIds = [], fallbackLibraryId = null) {
  const ids = new Set();
  for (const id of affectedLibraryIds || []) if (id) ids.add(id);
  if (fallbackLibraryId) ids.add(fallbackLibraryId);
  if (Array.isArray(snapshot?.media) && Array.isArray(affectedItemIds) && affectedItemIds.length) {
    const itemIdSet = new Set(affectedItemIds);
    for (const item of snapshot.media) {
      if (itemIdSet.has(item.database_id) && item.library_id) ids.add(item.library_id);
    }
  }
  return [...ids];
}

export function normalizeCanonicalSearchMatch(row) {
  if (!row?.title_id || !row?.media_type) return null;
  const defaults = row.defaults || {};
  const tmdbIdentity = Array.isArray(row.identities)
    ? row.identities.find((entry) => entry.provider === 'tmdb')?.work_id
    : null;
  const tmdbId = tmdbIdentity && /^[1-9][0-9]*$/.test(String(tmdbIdentity)) ? Number(tmdbIdentity) : null;
  const bookIdentity = row.media_type === 'book' && Array.isArray(row.identities)
    ? row.identities.find((entry) => entry.provider === 'open_library_work')?.work_id
    : null;
  const gameIdentity = row.media_type === 'game' && Array.isArray(row.identities)
    ? row.identities.find((entry) => entry.provider === 'rawg')?.work_id
    : null;
  return {
    source: 'catalogue',
    rawg_game_id: /^[1-9][0-9]{0,14}$/.test(gameIdentity || '') ? gameIdentity : null,
    book_work_id: /^[1-9][0-9]{0,19}W$/.test(bookIdentity || '') ? bookIdentity : null,
    creator: defaults.creator || null,
    canonical_title_id: row.title_id,
    type: row.media_type,
    tmdb_id: tmdbId,
    title: defaults.title || '',
    year: defaults.year ?? null,
    poster_url: defaults.poster_url || null,
    overview: defaults.description || '',
    original_title: Array.isArray(defaults.alternate_titles) && defaults.alternate_titles[0] ? defaults.alternate_titles[0] : null,
    identities: Array.isArray(row.identities) ? row.identities : [],
    details: {
      director: defaults.director || null,
      creator: defaults.creator || null,
      description: defaults.description || null,
      genres: Array.isArray(defaults.genres) ? defaults.genres : [],
      runtime: defaults.runtime ?? null,
    },
    viewer_has_version: Boolean(row.viewer_has_version),
    viewer_entry_count: Number(row.viewer_entry_count) || 0,
    viewer_details: row.viewer_details || null,
  };
}

export function descriptiveFormFromDetails(details = {}, fallbackType = 'film') {
  return {
    title: details?.title || '',
    type: details?.type || fallbackType,
    year: details?.year ?? '',
    creator: details?.creator || '',
    director: details?.director || '',
    description: details?.description || '',
    poster_url: details?.poster_url || '',
    genres: Array.isArray(details?.genres) ? details.genres.join(', ') : (details?.genres || ''),
    runtime: details?.runtime ?? '',
  };
}

export function buildImportForm(sourceItem = {}, inspection = null, {
  metadataSource = 'source_snapshot',
  existingVersionAction = 'keep_existing',
} = {}) {
  const type = inspection?.media_type || sourceItem.type || 'film';
  let chosenDetails;
  if (inspection?.recipient_has_version && existingVersionAction === 'keep_existing' && inspection.recipient_details) {
    chosenDetails = inspection.recipient_details;
  } else if (metadataSource === 'canonical_default' && inspection?.has_canonical_defaults && inspection.canonical_defaults) {
    chosenDetails = inspection.canonical_defaults;
  } else {
    chosenDetails = inspection?.source_snapshot || sourceItem;
  }

  return {
    ...descriptiveFormFromDetails(chosenDetails, type),
    // Never carry another user's private state into an import draft.
    notes: '',
    format: '',
    platforms: '',
    owned: false,
    star_rating: null,
  };
}

export function buildCanonicalDefaultsPayload(form = {}) {
  const optionalInteger = (value, min, max) => {
    if (value === '' || value === null || value === undefined) return null;
    const number = Number(value);
    if (!Number.isInteger(number) || number < min || (max !== undefined && number > max)) return undefined;
    return number;
  };
  const title = String(form.title || '').trim();
  const year = optionalInteger(form.year, 1000, 9999);
  const runtime = optionalInteger(form.runtime, 1);
  if (!title || year === undefined || runtime === undefined) return null;
  const genres = [...new Set(String(form.genres || '').split(',').map((part) => part.trim()).filter(Boolean))];
  const payload = {
    title,
    year,
    creator: String(form.creator || '').trim() || null,
    director: String(form.director || '').trim() || null,
    description: String(form.description || '').trim() || null,
    poster_url: String(form.poster_url || '').trim() || null,
    genres,
    runtime,
  };
  const alternateTitles = String(form.alternate_titles || '')
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter(Boolean);
  if (alternateTitles.length) payload.alternate_titles = [...new Set(alternateTitles)];
  return payload;
}

export function formatFieldValueForInput(field, value) {
  if (value === null || value === undefined) return '';
  if (field === 'genres') return Array.isArray(value) ? value.join(', ') : String(value);
  return String(value);
}

export function detailChangesFromFormPayload(details, savedDetails, fallbackFields = []) {
  const changes = {};
  for (const [field, value] of Object.entries(details)) {
    const previous = savedDetails[field];
    const same = Array.isArray(value) && Array.isArray(previous)
      ? value.length === previous.length && value.every((entry, idx) => entry === previous[idx])
      : value === previous;
    if (!same || fallbackFields.includes(field)) changes[field] = value;
  }
  return changes;
}

export function mediaFormPayload(form) {
  const optionalNumber = (value, { min, max } = {}) => {
    if (value === '') return null;
    const number = Number(value);
    if (!Number.isInteger(number) || (min !== undefined && number < min) || (max !== undefined && number > max)) return undefined;
    return number;
  };
  const year = optionalNumber(form.year, { min: 1000, max: 3000 });
  const runtime = optionalNumber(form.runtime, { min: 1 });
  if (!form.title.trim() || year === undefined || runtime === undefined) return null;
  const list = (value) => [...new Set(value.split(',').map((part) => part.trim()).filter(Boolean))];
  return {
    title: form.title.trim(), type: form.type, year, creator: form.creator.trim() || null, director: form.director.trim() || null,
    description: form.description.trim() || null, notes: form.notes.trim() || null, poster_url: form.poster_url.trim() || null,
    format: form.format.trim() || null, platforms: list(form.platforms), genres: list(form.genres), runtime, owned: form.owned,
  };
}

export function buildImportOverrides(item, sourceItem, inspection, options) {
  const { descriptive, entry } = splitMediaChanges(item);
  const baseline = mediaFormPayload(buildImportForm(sourceItem, inspection, options)) || {};
  return { ...detailChangesFromFormPayload(descriptive, baseline), ...entry };
}
