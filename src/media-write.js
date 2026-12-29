import { supabaseRequest } from './supabase.js';
import { formatEnrichmentCooldown } from './enrichment-cooldown.js';

const enrichmentCandidateCache = new Map();
const ENRICHMENT_CACHE_MS = 30 * 60 * 1000;

function cachedEnrichment(key) {
  const cached = enrichmentCandidateCache.get(key);
  if (!cached || cached.expiresAt <= Date.now()) {
    enrichmentCandidateCache.delete(key);
    return null;
  }
  return cached.value;
}

async function cachedEnrichmentRequest(key, request) {
  const cached = cachedEnrichment(key);
  if (cached) return cached;
  const pending = { value: request(), expiresAt: Date.now() + ENRICHMENT_CACHE_MS };
  enrichmentCandidateCache.set(key, pending);
  try {
    const value = await pending.value;
    if (enrichmentCandidateCache.get(key) === pending) {
      enrichmentCandidateCache.set(key, { value, expiresAt: Date.now() + ENRICHMENT_CACHE_MS });
    }
    return value;
  } catch (error) {
    if (enrichmentCandidateCache.get(key) === pending) enrichmentCandidateCache.delete(key);
    throw error;
  }
}

export async function updateMediaItem(accessToken, databaseId, changes) {
  if (!accessToken || !databaseId) throw new Error('You must be signed in to edit this item.');

  const updated = await supabaseRequest('/rest/v1/media_items?id=eq.' + encodeURIComponent(databaseId), {
    method: 'PATCH',
    fresh: true,
    body: changes,
    headers: {
      Authorization: 'Bearer ' + accessToken,
      'Content-Type': 'application/json',
      Prefer: 'return=representation',
    },
  });

  if (!updated?.[0]) throw new Error('The item was not updated.');
  return updated[0];
}

export function setMediaStarRating(accessToken, databaseId, starRating, identityPreview = false) {
  if (!accessToken || !databaseId) throw new Error('You must be signed in to rate this item.');
  return supabaseRequest('/rest/v1/rpc/set_media_star_rating', {
    method: 'POST', fresh: true,
    body: {
      target_media_item_id: databaseId,
      rating_value: starRating,
      ...(identityPreview ? { identity_preview: true } : {}),
    },
    headers: { Authorization: 'Bearer ' + accessToken, 'Content-Type': 'application/json' },
  });
}

export async function replaceMediaShelfMemberships(accessToken, databaseId, currentShelfIds, selectedShelfIds, { date = null, datePreview = false, placementPreview = false } = {}) {
  const headers = { Authorization: 'Bearer ' + accessToken, 'Content-Type': 'application/json' };
  const selected = new Set(selectedShelfIds);
  const current = new Set(currentShelfIds);
  const additions = selectedShelfIds.filter((shelfId) => !current.has(shelfId));
  const removals = currentShelfIds.filter((shelfId) => !selected.has(shelfId));

  if (additions.length || removals.length) {
    try {
      await supabaseRequest('/rest/v1/rpc/change_media_shelf_memberships', {
        method: 'POST', fresh: true, headers,
        body: { target_media_item_id: databaseId, additions, removals, chosen_date: date, date_preview: datePreview, placement_preview: placementPreview },
      });
      return;
    } catch (error) {
      if (error?.code !== 'PGRST202' || date || datePreview || placementPreview) throw error;
    }
  }

  // Add first: a failed request leaves existing memberships untouched.
  if (additions.length) {
    try {
      await supabaseRequest('/rest/v1/rpc/append_media_shelf_memberships', {
        method: 'POST', fresh: true,
        body: { target_media_item_id: databaseId, target_shelf_ids: additions },
        headers,
      });
    } catch (error) {
      if (error?.code !== 'PGRST202') throw error;
      const query = new URLSearchParams({ shelf_id: `in.(${additions.join(',')})`, select: 'shelf_id,position' });
      const memberships = await supabaseRequest('/rest/v1/shelf_media_items?' + query, { fresh: true, headers });
      const maximums = memberships.reduce((map, row) => map.set(row.shelf_id, Math.max(map.get(row.shelf_id) || 0, Number(row.position) || 0)), new Map());
      await supabaseRequest('/rest/v1/shelf_media_items', {
        method: 'POST', fresh: true,
        body: additions.map((shelfId) => ({ shelf_id: shelfId, media_item_id: databaseId, position: (maximums.get(shelfId) || 0) + 1000 })),
        headers: { ...headers, Prefer: 'return=minimal' },
      });
    }
  }

  // Remove only memberships that were explicitly deselected. If a removal
  // fails, undo newly-created memberships so the visible state stays truthful.
  try {
    for (const shelfId of removals) {
      await supabaseRequest('/rest/v1/shelf_media_items?media_item_id=eq.' + encodeURIComponent(databaseId) + '&shelf_id=eq.' + encodeURIComponent(shelfId), {
        method: 'DELETE',
        fresh: true,
        headers,
      });
    }
  } catch (error) {
    await Promise.all(additions.map((shelfId) => supabaseRequest('/rest/v1/shelf_media_items?media_item_id=eq.' + encodeURIComponent(databaseId) + '&shelf_id=eq.' + encodeURIComponent(shelfId), {
      method: 'DELETE',
      fresh: true,
      headers,
    }).catch(() => null)));
    throw error;
  }
}

export function setMediaDeleted(accessToken, databaseId, deleted) {
  return supabaseRequest('/rest/v1/media_items?id=eq.' + encodeURIComponent(databaseId), {
    method: 'PATCH', fresh: true,
    body: { deleted_at: deleted ? new Date().toISOString() : null },
    headers: { Authorization: 'Bearer ' + accessToken, 'Content-Type': 'application/json', Prefer: 'return=minimal' },
  });
}

export function createMediaItem(accessToken, item) {
  return supabaseRequest('/rest/v1/media_items', { method: 'POST', fresh: true, body: item,
    headers: { Authorization: 'Bearer ' + accessToken, 'Content-Type': 'application/json', Prefer: 'return=representation' } });
}

export async function createMediaOnShelves(accessToken, item, shelfIds, placementPreview = false) {
  try {
    return await supabaseRequest('/rest/v1/rpc/create_media_on_shelves', {
      method: 'POST', fresh: true, headers: { Authorization: 'Bearer ' + accessToken },
      body: { item_payload: item, shelf_ids: shelfIds, placement_preview: placementPreview },
    });
  } catch (error) {
    if (error?.code !== 'PGRST202' || placementPreview) throw error;
  }
  const [created] = await createMediaItem(accessToken, item);
  if (!created?.id) throw new Error('The item could not be created.');
  try {
    await replaceMediaShelfMemberships(accessToken, created.id, [], shelfIds);
    return created;
  } catch (error) {
    await permanentlyDeleteMedia(accessToken, created.id).catch(() => null);
    throw error;
  }
}

export function addMediaOnShelves(accessToken, item, shelfIds, placementPreview, activityPreview) {
  return supabaseRequest('/rest/v1/rpc/add_media_on_shelves', {
    method: 'POST', fresh: true, headers: { Authorization: 'Bearer ' + accessToken },
    body: { item_payload: item, shelf_ids: shelfIds, placement_preview: placementPreview, activity_preview: activityPreview },
  });
}

export function createCollaborativeShelfItem(accessToken, shelfId, item) {
  return supabaseRequest('/rest/v1/rpc/create_collaborative_shelf_item', {
    method: 'POST', fresh: true,
    body: { target_shelf_id: shelfId, item_payload: item },
    headers: { Authorization: 'Bearer ' + accessToken, 'Content-Type': 'application/json' },
  });
}

export function permanentlyDeleteMedia(accessToken, databaseId) {
  return supabaseRequest('/rest/v1/media_items?id=eq.' + encodeURIComponent(databaseId), {
    method: 'DELETE', fresh: true,
    headers: { Authorization: 'Bearer ' + accessToken, Prefer: 'return=representation' },
  });
}

export function createShelf(accessToken, shelf) {
  return supabaseRequest('/rest/v1/shelves', { method: 'POST', fresh: true, body: shelf,
    headers: { Authorization: 'Bearer ' + accessToken, 'Content-Type': 'application/json', Prefer: 'return=representation' } });
}

export function updateShelf(accessToken, shelfId, changes) {
  return supabaseRequest('/rest/v1/shelves?id=eq.' + encodeURIComponent(shelfId), { method: 'PATCH', fresh: true, body: changes,
    headers: { Authorization: 'Bearer ' + accessToken, 'Content-Type': 'application/json', Prefer: 'return=representation' } });
}

export function updateCollection(accessToken, collectionId, changes) {
  return supabaseRequest('/rest/v1/collections?id=eq.' + encodeURIComponent(collectionId), { method: 'PATCH', fresh: true, body: changes,
    headers: { Authorization: 'Bearer ' + accessToken, 'Content-Type': 'application/json', Prefer: 'return=representation' } });
}

export function deleteShelf(accessToken, shelfId) {
  return supabaseRequest('/rest/v1/shelves?id=eq.' + encodeURIComponent(shelfId), { method: 'DELETE', fresh: true,
    headers: { Authorization: 'Bearer ' + accessToken, Prefer: 'return=representation' } });
}

export function createLibrary(accessToken, library) {
  return supabaseRequest('/rest/v1/libraries', { method: 'POST', fresh: true, body: library,
    headers: { Authorization: 'Bearer ' + accessToken, 'Content-Type': 'application/json', Prefer: 'return=representation' } });
}

export function updateLibrary(accessToken, libraryId, changes) {
  return supabaseRequest('/rest/v1/libraries?id=eq.' + encodeURIComponent(libraryId), {
    method: 'PATCH', fresh: true, body: changes,
    headers: { Authorization: 'Bearer ' + accessToken, 'Content-Type': 'application/json', Prefer: 'return=representation' },
  });
}

export function permanentlyDeleteLibrary(accessToken, libraryId) {
  return supabaseRequest('/rest/v1/rpc/permanently_delete_library', {
    method: 'POST', fresh: true,
    body: { target_library_id: libraryId },
    headers: { Authorization: 'Bearer ' + accessToken, 'Content-Type': 'application/json' },
  });
}

export async function moveMediaToShelf(accessToken, mediaItemId, sourceShelfId, destinationShelfId, { date = null, datePreview = false, placementPreview = false } = {}) {
  const body = { target_media_item_id: mediaItemId, source_shelf_id: sourceShelfId, destination_shelf_id: destinationShelfId };
  const request = { method: 'POST', fresh: true, headers: { Authorization: 'Bearer ' + accessToken } };
  try {
    return await supabaseRequest('/rest/v1/rpc/move_media_with_logged_date', {
      ...request, body: { ...body, chosen_date: date, date_preview: datePreview, placement_preview: placementPreview },
    });
  } catch (error) {
    if (error?.code !== 'PGRST202' || date || datePreview || placementPreview) throw error;
    return supabaseRequest('/rest/v1/rpc/move_media_to_shelf', { ...request, body });
  }
}

export function moveShelfToLibrary(accessToken, shelfId, libraryId) {
  return supabaseRequest('/rest/v1/rpc/move_shelf_to_library', {
    method: 'POST', fresh: true, body: { source_shelf_id: shelfId, destination_library_id: libraryId },
    headers: { Authorization: 'Bearer ' + accessToken, 'Content-Type': 'application/json' },
  });
}

export function copyShelfToLibrary(accessToken, shelfId, libraryId, name, shareToken = null) {
  return supabaseRequest('/rest/v1/rpc/copy_shelf_to_library', {
    method: 'POST', fresh: true,
    body: { source_shelf_id: shelfId, destination_library_id: libraryId, destination_name: name, share_token: shareToken },
    headers: { Authorization: 'Bearer ' + accessToken, 'Content-Type': 'application/json' },
  });
}

export function completeShelfOrder(orderedMediaIds, membershipRows, activeMediaRows) {
  const activeIds = new Set(activeMediaRows.map((row) => row.id));
  const includedIds = new Set(orderedMediaIds);
  const serverOnlyIds = membershipRows
    .map((row) => row.media_item_id)
    .filter((id) => {
      if (!activeIds.has(id) || includedIds.has(id)) return false;
      includedIds.add(id);
      return true;
    });
  return [...orderedMediaIds, ...serverOnlyIds];
}

async function loadCompleteActiveShelfOrder(accessToken, shelfId, orderedMediaIds) {
  const authorization = { Authorization: 'Bearer ' + accessToken };
  const membershipQuery = new URLSearchParams({
    shelf_id: `eq.${shelfId}`,
    select: 'media_item_id,position,created_at',
    order: 'position.asc,created_at.asc,media_item_id.asc',
  });
  const memberships = await supabaseRequest('/rest/v1/shelf_media_items?' + membershipQuery, { fresh: true, headers: authorization });
  const membershipIds = [...new Set(memberships.map((row) => row.media_item_id))];
  if (!membershipIds.length) return orderedMediaIds;
  const mediaQuery = new URLSearchParams({
    select: 'id',
    id: `in.(${membershipIds.join(',')})`,
    deleted_at: 'is.null',
  });
  const activeMedia = await supabaseRequest('/rest/v1/media_items?' + mediaQuery, { fresh: true, headers: authorization });
  return completeShelfOrder(orderedMediaIds, memberships, activeMedia);
}

export async function reorderShelfMedia(accessToken, shelfId, orderedMediaIds, dateOrder) {
  if (dateOrder !== undefined) {
    return supabaseRequest('/rest/v1/rpc/save_dated_shelf_order', { method: 'POST', fresh: true,
      body: { target_shelf_id: shelfId, ordered_media_ids: orderedMediaIds, requested_date_order: dateOrder },
      headers: { Authorization: 'Bearer ' + accessToken, 'Content-Type': 'application/json' } });
  }
  let completeOrder = orderedMediaIds;
  try {
    completeOrder = await loadCompleteActiveShelfOrder(accessToken, shelfId, orderedMediaIds);
  } catch {
    // The resilient RPC can save the visible subset directly. This preflight
    // exists for databases that have not received that migration yet.
  }
  return supabaseRequest('/rest/v1/rpc/reorder_shelf_media', { method: 'POST', fresh: true, body: { target_shelf_id: shelfId, ordered_media_ids: completeOrder }, headers: { Authorization: 'Bearer ' + accessToken, 'Content-Type': 'application/json' } });
}

export async function reorderShelves(accessToken, collectionId, section, orderedShelfIds) {
  try {
    return await supabaseRequest('/rest/v1/rpc/reorder_shelves', { method: 'POST', fresh: true, body: { target_collection_id: collectionId, target_section: section, ordered_shelf_ids: orderedShelfIds }, headers: { Authorization: 'Bearer ' + accessToken, 'Content-Type': 'application/json' } });
  } catch {
    // Same ownership-safe fallback as media ordering.
    for (let index = 0; index < orderedShelfIds.length; index += 1) {
      await supabaseRequest('/rest/v1/shelves?id=eq.' + encodeURIComponent(orderedShelfIds[index]) + '&collection_id=eq.' + encodeURIComponent(collectionId) + '&section=eq.' + encodeURIComponent(section), {
        method: 'PATCH', fresh: true, body: { position: (index + 1) * 1000 },
        headers: { Authorization: 'Bearer ' + accessToken, 'Content-Type': 'application/json', Prefer: 'return=minimal' },
      });
    }
  }
}

export function reorderLibraryShelves(accessToken, libraryId, orderedShelfIds) {
  return supabaseRequest('/rest/v1/rpc/reorder_library_shelves', {
    method: 'POST', fresh: true, body: { target_library_id: libraryId, ordered_shelf_ids: orderedShelfIds },
    headers: { Authorization: 'Bearer ' + accessToken, 'Content-Type': 'application/json' },
  });
}

export function reorderCollectionLibraries(accessToken, collectionId, orderedLibraryIds) {
  return supabaseRequest('/rest/v1/rpc/reorder_collection_libraries', {
    method: 'POST', fresh: true,
    body: { target_collection_id: collectionId, ordered_library_ids: orderedLibraryIds },
    headers: { Authorization: 'Bearer ' + accessToken, 'Content-Type': 'application/json' },
  });
}

export function reorderMainWatchlist(accessToken, orderedShelfIds) {
  return supabaseRequest('/rest/v1/rpc/reorder_main_watchlist', { method: 'POST', fresh: true, body: { ordered_shelf_ids: orderedShelfIds },
    headers: { Authorization: 'Bearer ' + accessToken, 'Content-Type': 'application/json' } });
}

export function reorderCollections(accessToken, orderedCollectionIds) {
  return supabaseRequest('/rest/v1/rpc/reorder_collections', { method: 'POST', fresh: true, body: { ordered_collection_ids: orderedCollectionIds },
    headers: { Authorization: 'Bearer ' + accessToken, 'Content-Type': 'application/json' } });
}

export async function bulkImportMedia(accessToken, collectionId, shelfIds, section, items, placementPreview = false) {
  const body = { target_collection_id: collectionId, target_shelf_ids: shelfIds, target_section: section, import_items: items };
  const request = { method: 'POST', fresh: true, headers: { Authorization: 'Bearer ' + accessToken } };
  try {
    return await supabaseRequest('/rest/v1/rpc/bulk_import_media_with_placement', {
      ...request, body: { ...body, placement_preview: placementPreview },
    });
  } catch (error) {
    if (error?.code !== 'PGRST202' || placementPreview) throw error;
    return supabaseRequest('/rest/v1/rpc/bulk_import_media_to_shelves', { ...request, body });
  }
}

export function importCollectionBackup(accessToken, collectionId, backup, identityPreview = false) {
  return supabaseRequest('/rest/v1/rpc/import_collection_backup', { method: 'POST', fresh: true,
    body: {
      target_collection_id: collectionId,
      backup,
      ...(identityPreview ? { identity_preview: true } : {}),
    },
    headers: { Authorization: 'Bearer ' + accessToken, 'Content-Type': 'application/json' } });
}

async function requestEnrichment(accessToken, kind, body, signal) {
  try {
    return await supabaseRequest(`/functions/v1/enrich-${kind}`, {
      method: 'POST',
      fresh: true,
      signal,
      body,
      headers: { Authorization: 'Bearer ' + accessToken, 'Content-Type': 'application/json' },
    });
  } catch (error) {
    if (error?.status === 429 && Number.isFinite(error.retryAfter) && error.retryAfter > 0) {
      error.message = `Please wait ${formatEnrichmentCooldown(error.retryAfter)} before enriching again.`;
    }
    throw error;
  }
}

export function searchCanonicalTitles(accessToken, query, targetTypes = null, { cataloguePreview = false } = {}) {
  const cleaned = String(query || '').trim().replace(/\s+/g, ' ');
  return supabaseRequest('/rest/v1/rpc/search_canonical_titles', {
    method: 'POST', fresh: true,
    body: {
      search_query: cleaned,
      target_types: Array.isArray(targetTypes) && targetTypes.length ? targetTypes : null,
      max_results: 12,
      ...(cataloguePreview ? { catalogue_preview: true } : {}),
    },
    headers: { Authorization: 'Bearer ' + accessToken, 'Content-Type': 'application/json' },
  });
}

export function getCanonicalTitleForViewer(accessToken, titleId, { cataloguePreview = false } = {}) {
  return supabaseRequest('/rest/v1/rpc/get_canonical_title_for_viewer', {
    method: 'POST', fresh: true,
    body: {
      target_title_id: titleId,
      ...(cataloguePreview ? { catalogue_preview: true } : {}),
    },
    headers: { Authorization: 'Bearer ' + accessToken, 'Content-Type': 'application/json' },
  });
}

export function getMediaItemVersionContext(accessToken, databaseId, { cataloguePreview = false } = {}) {
  return supabaseRequest('/rest/v1/rpc/get_media_item_version_context', {
    method: 'POST', fresh: true,
    body: {
      target_media_item_id: databaseId,
      ...(cataloguePreview ? { catalogue_preview: true } : {}),
    },
    headers: { Authorization: 'Bearer ' + accessToken, 'Content-Type': 'application/json' },
  });
}

export async function saveMediaItemDetails(accessToken, databaseId, changes, {
  resetFields = [],
  resetAllOverrides = false,
  cataloguePreview = false,
  noteSave = false,
  notesPreview = false,
} = {}) {
  if (!accessToken || !databaseId) throw new Error('You must be signed in to edit this item.');
  try {
    const rpc = noteSave ? 'save_media_item_with_note' : 'save_media_item_details';
    return await supabaseRequest('/rest/v1/rpc/' + rpc, {
      method: 'POST', fresh: true,
      body: {
        target_media_item_id: databaseId,
        changes: changes || {},
        reset_fields: resetFields,
        reset_all_overrides: Boolean(resetAllOverrides),
        ...(cataloguePreview ? { catalogue_preview: true } : {}),
        ...(noteSave && notesPreview ? { notes_preview: true } : {}),
      },
      headers: { Authorization: 'Bearer ' + accessToken, 'Content-Type': 'application/json' },
    });
  } catch (error) {
    if (error?.code !== 'PGRST202' || resetAllOverrides || resetFields.length || cataloguePreview || noteSave) throw error;
    const item = await updateMediaItem(accessToken, databaseId, changes);
    return {
      item,
      scope: 'legacy',
      title_id: null,
      affected_item_ids: [databaseId],
      affected_library_ids: item?.library_id ? [item.library_id] : [],
    };
  }
}

export function inspectImportSource(accessToken, sourceMediaItemId, { shareToken = null, cataloguePreview = false } = {}) {
  return supabaseRequest('/rest/v1/rpc/inspect_import_source', {
    method: 'POST', fresh: true,
    body: {
      source_media_item_id: sourceMediaItemId,
      share_token: shareToken || null,
      ...(cataloguePreview ? { catalogue_preview: true } : {}),
    },
    headers: { Authorization: 'Bearer ' + accessToken, 'Content-Type': 'application/json' },
  });
}

export function importMediaToShelves(accessToken, {
  sourceMediaItemId,
  destinationCollectionId,
  destinationLibraryId,
  shelfIds,
  metadataSource,
  existingVersionAction,
  overrides = {},
  shareToken = null,
  placementPreview = false,
  cataloguePreview = false,
  requestItemId = null,
}) {
  return supabaseRequest('/rest/v1/rpc/import_media_to_shelves', {
    method: 'POST', fresh: true,
    body: {
      source_media_item_id: sourceMediaItemId,
      destination_collection_id: destinationCollectionId,
      destination_library_id: destinationLibraryId,
      shelf_ids: shelfIds,
      metadata_source: metadataSource,
      existing_version_action: existingVersionAction,
      overrides,
      share_token: shareToken || null,
      placement_preview: Boolean(placementPreview),
      catalogue_preview: Boolean(cataloguePreview),
      request_item_id: requestItemId || null,
    },
    headers: { Authorization: 'Bearer ' + accessToken, 'Content-Type': 'application/json' },
  });
}

export function updateCanonicalTitleDefaults(accessToken, titleId, nextDefaults, reason, { cataloguePreview = false } = {}) {
  return supabaseRequest('/rest/v1/rpc/update_canonical_title_defaults', {
    method: 'POST', fresh: true,
    body: {
      target_title_id: titleId,
      next_defaults: nextDefaults,
      edit_reason: reason,
      ...(cataloguePreview ? { catalogue_preview: true } : {}),
    },
    headers: { Authorization: 'Bearer ' + accessToken, 'Content-Type': 'application/json' },
  });
}

export function enrichSectionPosters(accessToken, collectionId, section, libraryId = null, { cataloguePreview = false } = {}) {
  return requestEnrichment(accessToken, 'poster', { collection_id: collectionId, library_id: libraryId, enrich_section: section, ...(cataloguePreview ? { catalogue_preview: true } : {}) });
}

export function searchPosterCandidates(accessToken, mediaItemId, { cataloguePreview = false } = {}) {
  return cachedEnrichmentRequest(`poster:${cataloguePreview ? 'preview:' : ''}${mediaItemId}`, () => requestEnrichment(accessToken, 'poster', { media_item_id: mediaItemId, ...(cataloguePreview ? { catalogue_preview: true } : {}) }));
}

export function choosePosterCandidate(accessToken, mediaItemId, posterUrl, { cataloguePreview = false } = {}) {
  enrichmentCandidateCache.delete(`poster:${mediaItemId}`);
  enrichmentCandidateCache.delete(`poster:preview:${mediaItemId}`);
  return requestEnrichment(accessToken, 'poster', { media_item_id: mediaItemId, choose_url: posterUrl, ...(cataloguePreview ? { catalogue_preview: true } : {}) });
}

export function enrichSectionDetails(accessToken, collectionId, section, libraryId = null, { cataloguePreview = false } = {}) {
  return requestEnrichment(accessToken, 'details', { collection_id: collectionId, library_id: libraryId, enrich_section: section, ...(cataloguePreview ? { catalogue_preview: true } : {}) });
}

export function searchDetailCandidates(accessToken, mediaItemId, { cataloguePreview = false } = {}) {
  return cachedEnrichmentRequest(`details:${cataloguePreview ? 'preview:' : ''}${mediaItemId}`, () => requestEnrichment(accessToken, 'details', { media_item_id: mediaItemId, ...(cataloguePreview ? { catalogue_preview: true } : {}) }));
}

export function searchDraftEnrichment(accessToken, kind, draft) {
  const key = JSON.stringify(['draft', kind, accessToken, draft.type, draft.title, draft.year, draft.book_work_id, draft.rawg_game_id]);
  return cachedEnrichmentRequest(key, () => requestEnrichment(accessToken, kind, { draft }));
}

export function searchScreenTitles(accessToken, title) {
  const query = title.trim().replace(/\s+/g, ' ');
  const key = JSON.stringify(['screen-title-search', accessToken, query.toLowerCase()]);
  return cachedEnrichmentRequest(key, () => requestEnrichment(
    accessToken, 'details', { screen_title_query: query }, AbortSignal.timeout?.(15_000),
  ));
}

export function loadScreenTitle(accessToken, { type, tmdb_id }) {
  const key = JSON.stringify(['screen-title-match', accessToken, type, tmdb_id]);
  return cachedEnrichmentRequest(key, () => requestEnrichment(
    accessToken, 'details', { screen_title_match: { type, tmdb_id } }, AbortSignal.timeout?.(15_000),
  ));
}

export function searchBookTitles(accessToken, title, cataloguePreview) {
  const query = title.trim().replace(/\s+/g, ' ');
  const key = JSON.stringify(['book-title-search', accessToken, cataloguePreview, query.toLowerCase()]);
  return cachedEnrichmentRequest(key, () => requestEnrichment(
    accessToken, 'details', { book_title_query: query, catalogue_preview: cataloguePreview }, AbortSignal.timeout?.(17_000),
  ));
}

export function loadBookTitle(accessToken, workId, cataloguePreview) {
  const key = JSON.stringify(['book-title-match', accessToken, cataloguePreview, workId]);
  return cachedEnrichmentRequest(key, () => requestEnrichment(
    accessToken, 'details', { book_title_match: workId, catalogue_preview: cataloguePreview }, AbortSignal.timeout?.(17_000),
  ));
}

export function searchGameTitles(accessToken, title, cataloguePreview) {
  const query = title.trim().replace(/\s+/g, ' ');
  const cacheKey = JSON.stringify(['game-title-search', accessToken, cataloguePreview, query.toLowerCase()]);
  return cachedEnrichmentRequest(cacheKey, () => requestEnrichment(
    accessToken, 'details', { game_title_query: query, catalogue_preview: cataloguePreview }, AbortSignal.timeout?.(15_000),
  ));
}

export function loadGameTitle(accessToken, gameId, cataloguePreview) {
  const cacheKey = JSON.stringify(['game-title-match', accessToken, cataloguePreview, gameId]);
  return cachedEnrichmentRequest(cacheKey, () => requestEnrichment(
    accessToken, 'details', { game_title_match: gameId, catalogue_preview: cataloguePreview }, AbortSignal.timeout?.(15_000),
  ));
}

export function chooseDetailCandidate(accessToken, mediaItemId, candidate, { cataloguePreview = false } = {}) {
  enrichmentCandidateCache.delete(`details:${mediaItemId}`);
  enrichmentCandidateCache.delete(`details:preview:${mediaItemId}`);
  return requestEnrichment(accessToken, 'details', { media_item_id: mediaItemId, candidate, ...(cataloguePreview ? { catalogue_preview: true } : {}) });
}

export function setInterest(accessToken, userId, mediaItemId, enabled) {
  if (!accessToken || !userId || !mediaItemId) throw new Error('An approved signed-in account is required.');
  const path = '/rest/v1/media_interest?media_item_id=eq.' + encodeURIComponent(mediaItemId)
    + '&user_id=eq.' + encodeURIComponent(userId);
  return enabled
    ? supabaseRequest('/rest/v1/media_interest', { method: 'POST', fresh: true, body: { media_item_id: mediaItemId, user_id: userId }, headers: { Authorization: 'Bearer ' + accessToken, 'Content-Type': 'application/json', Prefer: 'resolution=ignore-duplicates' } })
    : supabaseRequest(path, { method: 'DELETE', fresh: true, headers: { Authorization: 'Bearer ' + accessToken } });
}
