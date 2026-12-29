import { supabaseRpc, supabaseSelect } from './supabase.js';
import { buildWatchDemand, buildWatchGroupIdentities } from './watch-demand.js';
import { SECTION_NOTE_DEFAULTS } from './section-notes.js';
import { canonicalReactionWorkKey, mediaReactionIdentity, qualifyingInterestCount } from './media-reactions.js';
import { chooseLibrary, normalizeLibrary } from './library-system.js';

const MEDIA_SELECT = 'id,legacy_id,collection_id,library_id,type,title,year,status,priority,notes,poster_url,creator,director,description,format,platforms,genres,rating,star_rating,owned,runtime,external_ids,deleted_at,created_at,updated_at';
const COLLABORATIVE_MEDIA_SELECT = `${MEDIA_SELECT},contributor_id,contributed_to_shelf_id`;
const PRE_OWNED_MEDIA_SELECT = MEDIA_SELECT.replace(',owned', '');
const LEGACY_MEDIA_SELECT = PRE_OWNED_MEDIA_SELECT.replace(',star_rating', '');
const MEDIA_CARD_SELECT = 'id,legacy_id,collection_id,library_id,type,title,year,status,priority,poster_url,creator,format,platforms,rating,star_rating,owned,deleted_at,created_at,updated_at';
const COLLABORATIVE_MEDIA_CARD_SELECT = `${MEDIA_CARD_SELECT},contributor_id,contributed_to_shelf_id`;
const MEDIA_DETAIL_SELECT = 'id,notes,creator,director,description,genres,runtime';
const SECTION_TYPES = { screen: ['film', 'television'], book: ['book'], game: ['game'] };

function query(table, parameters) {
  return table + '?' + new URLSearchParams(parameters).toString();
}

async function selectWithOptionalColumn(table, parameters, column, options) {
  const optional = [column].flat();
  if (!optional.length) return supabaseSelect(query(table, parameters), options);
  try {
    return await supabaseSelect(query(table, { ...parameters, select: [parameters.select, ...optional].join(',') }), options);
  } catch (error) {
    const missing = optional.find((name) => error?.message?.includes(name));
    if (error?.code !== '42703' || !missing) throw error;
    return selectWithOptionalColumn(table, parameters, optional.filter((name) => name !== missing), options);
  }
}

async function selectMediaItems(parameters, options) {
  try {
    return await selectWithOptionalColumn('media_items', { ...parameters, select: COLLABORATIVE_MEDIA_SELECT }, 'logged_on', options);
  } catch {
    try {
      return await supabaseSelect(query('media_items', { ...parameters, select: MEDIA_SELECT }), options);
    } catch {
      try {
        return await supabaseSelect(query('media_items', { ...parameters, select: PRE_OWNED_MEDIA_SELECT }), options);
      } catch {
        return supabaseSelect(query('media_items', { ...parameters, select: LEGACY_MEDIA_SELECT }), options);
      }
    }
  }
}

async function selectMediaCards(parameters, options) {
  try {
    return await selectWithOptionalColumn('media_items', { ...parameters, select: COLLABORATIVE_MEDIA_CARD_SELECT }, 'logged_on', options);
  } catch {
    return supabaseSelect(query('media_items', { ...parameters, select: MEDIA_CARD_SELECT }), options);
  }
}

async function selectEffectiveMediaItems(mediaIds, fallbackParams, { fresh, accessToken, signal, cataloguePreview = false, identityPreview = false } = {}) {
  if (!mediaIds.length) return [];
  try {
    const rows = await supabaseRpc('load_effective_media_items', {
      target_media_item_ids: mediaIds,
      ...(cataloguePreview ? { catalogue_preview: true } : {}),
      ...(identityPreview ? { identity_preview: true } : {}),
    }, { fresh, accessToken, signal });
    if (Array.isArray(rows)) return rows;
  } catch (error) {
    if (error?.code !== 'PGRST202') throw error;
  }
  return selectMediaItems(fallbackParams, { fresh, accessToken, signal });
}

export function mapSnapshot(collection, shelves, mediaItems, memberships, interests = [], publicProfiles = [], reactions = [], loadedSections = null, libraries = [], selectedLibrary = null, legacyReactionIdentity = false) {
  const membershipsByItem = new Map();
  const profileById = new Map(publicProfiles.map((profile) => [profile.id, profile]));
  const interestsByItem = new Map();
  for (const { media_item_id, user_id } of interests) {
    const person = profileById.get(user_id);
    if (!person) continue;
    const people = interestsByItem.get(media_item_id) || [];
    people.push(person);
    interestsByItem.set(media_item_id, people);
  }
  const reactionsByWork = new Map();

  for (const membership of memberships) {
    const current = membershipsByItem.get(membership.media_item_id) || [];
    current.push(membership);
    membershipsByItem.set(membership.media_item_id, current);
  }

  for (const reaction of reactions) {
    if (reaction.state && reaction.state !== 'active') continue;
    const person = profileById.get(reaction.user_id);
    const keys = [reaction.title_id ? `canonical:${reaction.title_id}` : reaction.work_key].filter(Boolean);
    for (const key of keys) {
      const current = reactionsByWork.get(key) || { like: [], priority: [] };
      if (person && !current[reaction.kind].some((entry) => entry.id === person.id)) current[reaction.kind].push(person);
      reactionsByWork.set(key, current);
    }
  }

  return {
    generatedAt: collection.updated_at,
    storage: 'supabase',
    schemaVersion: 2,
    collectionId: collection.id,
    ownerId: collection.owner_id,
    collectionTitle: collection.title,
    collectionDescription: collection.description || SECTION_NOTE_DEFAULTS.screen,
    collectionDescriptions: {
      screen: collection.description || SECTION_NOTE_DEFAULTS.screen,
      book: collection.book_description || SECTION_NOTE_DEFAULTS.book,
      game: collection.game_description || SECTION_NOTE_DEFAULTS.game,
    },
    libraries: libraries.map(normalizeLibrary),
    selectedLibrary: normalizeLibrary(selectedLibrary),
    loadedLibraries: selectedLibrary?.id ? [selectedLibrary.id] : [],
    mediaShelves: shelves.map((shelf) => ({
      shelf_id: shelf.id,
      library_id: shelf.library_id || selectedLibrary?.id || null,
      name: shelf.name,
      subtitle: shelf.subtitle || '',
      numbered: Boolean(shelf.is_numbered),
      datedItems: Boolean(shelf.is_dated),
      dateOrder: shelf.date_order ?? 'manual',
      queueList: Boolean(shelf.is_queue_list),
      readingList: Boolean(shelf.is_queue_list),
      section: shelf.section,
      position: shelf.position,
      deleted_at: shelf.deleted_at || null,
      required: shelf.is_required ?? (shelf.section === 'screen' && shelf.name.trim().toLowerCase() === 'watchlist'),
      showInMainWatchlist: shelf.show_in_main_watchlist ?? (shelf.section === 'screen' && shelf.name.trim().toLowerCase() === 'watchlist'),
      mainWatchlistPosition: shelf.main_watchlist_position ?? shelf.position,
      ownerName: shelf.owner_name || null,
      ownerNote: shelf.owner_note || '',
      sourceCollectionId: shelf.source_collection_id || null,
      sourceOwnerId: shelf.source_owner_id || null,
      sourceOwnerName: shelf.source_owner_name || null,
      sourceSection: shelf.source_section || shelf.section,
      virtual: Boolean(shelf.virtual),
      collaborative: Boolean(shelf.collaborative),
      canCollaborate: Boolean(shelf.can_collaborate),
      collaboratorIds: Array.isArray(shelf.collaborator_ids) ? shelf.collaborator_ids : [],
    })),
    loadedSections: loadedSections || ['screen', 'book', 'game'],
    media: mediaItems.map((item) => {
      const membership = membershipsByItem.get(item.id) || [];
      const workReactions = reactionsByWork.get(canonicalReactionWorkKey(item))
        || (legacyReactionIdentity && reactionsByWork.get(mediaReactionIdentity(item)))
        || { like: [], priority: [] };
      return {
        item_id: item.legacy_id || item.id,
        database_id: item.id,
        collection_id: item.collection_id,
        library_id: item.library_id || selectedLibrary?.id || null,
        title: item.title,
        type: item.type,
        year: item.year,
        status: item.status,
        priority: item.priority,
        notes: item.notes,
        notes_spoiler: Boolean(item.notes_spoiler),
        poster_url: item.poster_url,
        creator: item.creator,
        director: item.director,
        description: item.description,
        format: item.format,
        platforms: item.platforms || [],
        genres: item.genres || [],
        rating: item.rating,
        star_rating: item.star_rating ?? null,
        owned: item.owned ?? false,
        runtime: item.runtime,
        logged_on: item.logged_on ?? null,
        details_loaded: Boolean(item.details_loaded ?? Object.hasOwn(item, 'description')),
        added_at: item.created_at,
        updated_at: item.updated_at,
        deleted_at: item.deleted_at || null,
        contributorId: item.contributor_id || null,
        contributedShelfId: item.contributed_to_shelf_id || null,
        contributor: item.contributor_id ? profileById.get(item.contributor_id) || null : null,
        lists: membership.map((entry) => entry.shelf_id),
        list_positions: Object.fromEntries(membership.map((entry) => [entry.shelf_id, entry.position])),
        external_ids: item.external_ids,
        ...(item.canonical_title_id ? { canonical_title_id: item.canonical_title_id } : {}),
        interests: interestsByItem.get(item.id) || [],
        likes: workReactions.like,
        priorities: workReactions.priority,
      };
    }),
  };
}

export async function loadPublicCollections({ fresh = false, accessToken, ownerIds, signal } = {}) {
  const ownerFilter = Array.isArray(ownerIds) && ownerIds.length
    ? { owner_id: 'in.(' + [...new Set(ownerIds)].join(',') + ')' }
    : {};
  try {
    return await supabaseSelect(query('collections', { ...ownerFilter, select: 'id,owner_id,title,slug,description,position', order: 'position.asc,title.asc' }), { fresh, accessToken, signal });
  } catch {
    try {
      return await supabaseSelect(query('collections', { ...ownerFilter, select: 'id,owner_id,title,slug,description', order: 'title.asc' }), { fresh, accessToken, signal });
    } catch {
      return supabaseSelect(query('collections', { ...ownerFilter, select: 'id,owner_id,title,slug', order: 'title.asc' }), { fresh, accessToken, signal });
    }
  }
}

export async function loadCollectionLibraries({ collectionId, includeDeleted = false, fresh = false, accessToken } = {}) {
  const rows = await supabaseSelect(query('libraries', {
    collection_id: 'eq.' + collectionId,
    ...(!includeDeleted ? { deleted_at: 'is.null' } : {}),
    select: '*',
    order: 'is_protected.desc,position.asc,created_at.asc',
  }), { fresh, accessToken });
  return rows.map(normalizeLibrary);
}

export async function loadCollectionsLibraries({ collectionIds = [], fresh = false, accessToken } = {}) {
  const ids = [...new Set((collectionIds || []).filter(Boolean))];
  if (!ids.length) return {};
  const rows = await supabaseSelect(query('libraries', {
    collection_id: 'in.(' + ids.join(',') + ')',
    deleted_at: 'is.null',
    select: '*',
    order: 'is_protected.desc,position.asc,created_at.asc',
  }), { fresh, accessToken });
  const grouped = Object.fromEntries(ids.map((id) => [id, []]));
  for (const library of (rows || []).map(normalizeLibrary)) {
    if (!library?.collectionId) continue;
    if (!grouped[library.collectionId]) grouped[library.collectionId] = [];
    grouped[library.collectionId].push(library);
  }
  return grouped;
}

export async function loadCompatibleShelves(collectionId, libraryIds, accessToken, { shelfId } = {}) {
  if (!libraryIds.length) return [];
  const rows = await selectWithOptionalColumn('shelves', {
    collection_id: 'eq.' + collectionId,
    library_id: `in.(${libraryIds.join(',')})`,
    ...(shelfId ? { id: 'eq.' + shelfId } : {}),
    deleted_at: 'is.null',
    select: 'id,library_id,name,section,position,is_queue_list',
    order: 'position.asc,id.asc',
  }, ['is_dated', 'date_order'], { fresh: true, accessToken });
  return rows.map(({ id, is_queue_list, is_dated, date_order, ...shelf }) => ({
    ...shelf, shelf_id: id, queueList: is_queue_list, datedItems: Boolean(is_dated), dateOrder: date_order,
  }));
}

export async function loadLibraryDeletionImpact({ libraryId, fresh = true, accessToken } = {}) {
  if (!libraryId) throw new Error('A library is required.');
  const [shelves, mediaItems] = await Promise.all([
    supabaseSelect(query('shelves', {
      library_id: 'eq.' + libraryId,
      select: 'id',
    }), { fresh, accessToken }),
    supabaseSelect(query('media_items', {
      library_id: 'eq.' + libraryId,
      select: 'id',
    }), { fresh, accessToken }),
  ]);
  return { shelfCount: shelves.length, itemCount: mediaItems.length };
}

export function mergeSectionSnapshot(current, sectionSnapshot) {
  if (!current || current.collectionId !== sectionSnapshot.collectionId) return sectionSnapshot;
  const incomingSections = new Set(sectionSnapshot.loadedSections || []);
  const incomingLibraries = new Set(sectionSnapshot.loadedLibraries || []);
  const replacesIncomingSection = (row) => {
    if (incomingLibraries.size) return incomingLibraries.has(row.library_id);
    for (const section of incomingSections) {
      if (row.section === section || SECTION_TYPES[section]?.includes(row.type)) return true;
    }
    return false;
  };
  const currentMediaById = new Map(current.media.map((row) => [row.database_id, row]));
  const nextSectionMedia = (sectionSnapshot.media || []).map((row) => {
    const previous = currentMediaById.get(row.database_id);
    return (!row.details_loaded && previous?.details_loaded) ? { ...row, notes: previous.notes, notes_spoiler: previous.notes_spoiler, creator: previous.creator, director: previous.director, description: previous.description, genres: previous.genres, runtime: previous.runtime, external_ids: row.external_ids ?? previous.external_ids, details_loaded: true } : row;
  });
  const replacedShelfIds = new Set((current.mediaShelves || []).filter(replacesIncomingSection).map((shelf) => shelf.shelf_id));
  const retainedMedia = (current.media || []).filter((row) => !replacesIncomingSection(row)).map((row) => {
    if (!incomingLibraries.size || !row.lists?.some((id) => replacedShelfIds.has(id))) return row;
    return {
      ...row,
      lists: row.lists.filter((id) => !replacedShelfIds.has(id)),
      list_positions: Object.fromEntries(Object.entries(row.list_positions || {}).filter(([id]) => !replacedShelfIds.has(id))),
    };
  });
  const uniqueRows = (rows, identity) => [...new Map(rows.map((row) => [identity(row), row])).values()];
  return {
    ...current,
    ...sectionSnapshot,
    collectionDescriptions: { ...current.collectionDescriptions, ...sectionSnapshot.collectionDescriptions },
    libraries: sectionSnapshot.libraries?.length ? sectionSnapshot.libraries : current.libraries,
    // Loading another library into the cache must never change what the user is
    // viewing. The explicit selection path updates selectedLibrary afterwards.
    selectedLibrary: current.selectedLibrary || sectionSnapshot.selectedLibrary,
    loadedLibraries: [...new Set([...(current.loadedLibraries || []), ...(sectionSnapshot.loadedLibraries || [])])],
    loadedSections: [...new Set([...(current.loadedSections || []), ...(sectionSnapshot.loadedSections || [])])],
    detailedLibraries: [...new Set([...(current.detailedLibraries || []), ...(sectionSnapshot.detailedLibraries || [])])],
    mediaShelves: uniqueRows([
      ...(current.mediaShelves || []).filter((row) => !replacesIncomingSection(row)),
      ...(sectionSnapshot.mediaShelves || []),
    ], (row) => row.shelf_id),
    detailedSections: current.detailedSections || [],
    media: uniqueRows([
      ...retainedMedia,
      ...nextSectionMedia,
    ], (row) => row.database_id || row.item_id),
  };
}

export function buildPriorityStampCounts(mediaItems, interests) {
  const identityByMediaId = buildWatchGroupIdentities(mediaItems);
  const usersByIdentity = new Map();

  for (const interest of interests || []) {
    const identity = identityByMediaId.get(interest.media_item_id);
    if (!identity || !interest.user_id) continue;

    const users = usersByIdentity.get(identity) || new Set();
    users.add(interest.user_id);
    usersByIdentity.set(identity, users);
  }

  return new Map(
    (mediaItems || []).map((item) => [
      item.id,
      usersByIdentity.get(identityByMediaId.get(item.id))?.size || 0,
    ]),
  );
}

export function buildPriorityStampInterests(mediaItems, reactions) {
  const mediaIdByWorkKey = new Map();
  for (const item of mediaItems || []) {
    const workKey = canonicalReactionWorkKey(item);
    if (!mediaIdByWorkKey.has(workKey)) mediaIdByWorkKey.set(workKey, item.id);
  }

  const seen = new Set();
  return (reactions || []).flatMap((reaction) => {
    if (
      reaction.kind !== 'priority' ||
      (reaction.state && reaction.state !== 'active') ||
      !reaction.user_id
    ) return [];
    const mediaItemId = mediaIdByWorkKey.get(reaction.title_id ? `canonical:${reaction.title_id}` : reaction.work_key);
    const identity = `${mediaItemId}|${reaction.user_id}`;
    if (!mediaItemId || seen.has(identity)) return [];
    seen.add(identity);
    return [{ media_item_id: mediaItemId, user_id: reaction.user_id }];
  });
}

export function sortTopmostWatchlistByInterest(
  mediaItems,
  demandByMediaId,
  priorityStampCountByMediaId = new Map(),
) {
  return (mediaItems || [])
    .map((item, originalIndex) => ({
      item,
      originalIndex,
      interest: demandByMediaId.get(item.id)?.length || 0,
      priorityStamps: priorityStampCountByMediaId.get(item.id) || 0,
    }))
    .sort(
      (left, right) =>
        right.interest - left.interest ||
        right.priorityStamps - left.priorityStamps ||
        left.originalIndex - right.originalIndex,
    )
    .map(({ item }) => item);
}

export function buildTopmostWatchlistItems(allMediaItems, collections, interests, publicProfiles, mirroredMediaIds) {
  const demandByMediaId = buildWatchDemand(
    allMediaItems,
    collections,
    interests,
    publicProfiles,
    mirroredMediaIds,
  );
  const watchlistedByMediaId = buildWatchDemand(
    allMediaItems,
    collections,
    [],
    publicProfiles,
    mirroredMediaIds,
  );
  const watchlistIdentityByMediaId = buildWatchGroupIdentities(allMediaItems);
  const priorityStampCountByMediaId = buildPriorityStampCounts(allMediaItems, interests);
  const interestedIdentities = new Set(interests.map((interest) => watchlistIdentityByMediaId.get(interest.media_item_id)).filter(Boolean));
  const representativeByIdentity = new Map();
  for (const item of allMediaItems) {
    const identity = watchlistIdentityByMediaId.get(item.id);
    const demand = demandByMediaId.get(item.id) || [];
    if (!interestedIdentities.has(identity) && demand.length < 2) continue;
    const current = representativeByIdentity.get(identity);
    if (!current || (mirroredMediaIds.has(item.id) && !mirroredMediaIds.has(current.id))) representativeByIdentity.set(identity, item);
  }
  const virtualMediaItems = sortTopmostWatchlistByInterest(
    [...representativeByIdentity.values()],
    demandByMediaId,
    priorityStampCountByMediaId,
  );
  return { demandByMediaId, watchlistedByMediaId, virtualMediaItems };
}

function sectionMediaFilter(section) {
  const types = SECTION_TYPES[section] || SECTION_TYPES.screen;
  return types.length === 1 ? 'eq.' + types[0] : 'in.(' + types.join(',') + ')';
}

async function loadSectionDirect(collection, section, options) {
  const { fresh, accessToken } = options;
  const loadShelves = async () => {
    const filters = { collection_id: 'eq.' + collection.id, section: 'eq.' + section, order: 'position.asc' };
    try {
      return await selectWithOptionalColumn('shelves', {
        ...filters,
        select: 'id,section,name,subtitle,is_queue_list,is_reading_list,is_numbered,position,deleted_at,is_required,show_in_main_watchlist,main_watchlist_position',
      }, ['is_dated', 'date_order'], { fresh, accessToken });
    } catch {
      return supabaseSelect(query('shelves', {
        ...filters,
        select: 'id,section,name,subtitle,is_queue_list,is_reading_list,position,deleted_at,is_required,show_in_main_watchlist,main_watchlist_position',
      }), { fresh, accessToken });
    }
  };
  const [shelves, mediaItems] = await Promise.all([
    loadShelves(),
    selectMediaCards({
      collection_id: 'eq.' + collection.id,
      type: sectionMediaFilter(section),
      order: 'created_at.asc',
    }, { fresh, accessToken }),
  ]);
  const mediaIds = mediaItems.map((item) => item.id);
  const workKeys = new Set(mediaItems.map(mediaReactionIdentity));
  const [memberships, interests, visibleReactions] = await Promise.all([
    shelves.length ? supabaseSelect(query('shelf_media_items', {
      shelf_id: 'in.(' + shelves.map((shelf) => shelf.id).join(',') + ')',
      select: 'shelf_id,media_item_id,position', order: 'position.asc',
    }), { fresh, accessToken }) : [],
    mediaIds.length ? supabaseSelect(query('media_interest', {
      media_item_id: 'in.(' + mediaIds.join(',') + ')', select: 'media_item_id,user_id',
    }), { fresh, accessToken }) : [],
    accessToken && workKeys.size ? supabaseSelect(query('media_reactions', {
      select: 'user_id,kind,work_key,state',
    }), { fresh, accessToken }) : [],
  ]);
  // The section RPC may be unavailable while a migration is being deployed. In
  // that case authenticated viewers must still receive their persisted stamps.
  // Never turn a failed reaction read into an empty successful snapshot: doing
  // so makes saved love/priority state appear to disappear after a refresh and
  // can overwrite a correct local cache.
  const reactions = visibleReactions.filter((row) => workKeys.has(row.work_key));
  const profileIds = [...new Set([
    ...interests.map((row) => row.user_id),
    ...reactions.map((row) => row.user_id),
    ...mediaItems.map((row) => row.contributor_id).filter(Boolean),
  ])];
  const publicProfiles = profileIds.length ? await supabaseSelect(query('public_profiles', {
    id: 'in.(' + profileIds.join(',') + ')', select: 'id,username,display_name',
  }), { fresh, accessToken }) : [];
  return { shelves, mediaItems, memberships, interests, publicProfiles, reactions };
}

async function loadLibraryDirect(collection, library, options) {
  const { fresh, accessToken } = options;
  const mediaTypeFilter = library.type === 'other' ? 'eq.other' : sectionMediaFilter(library.type);
  const [shelves, homeItems] = await Promise.all([
    selectWithOptionalColumn('shelves', {
      collection_id: 'eq.' + collection.id,
      library_id: 'eq.' + library.id,
      select: 'id,library_id,section,name,subtitle,is_queue_list,is_reading_list,is_numbered,position,deleted_at,is_required,show_in_main_watchlist,main_watchlist_position',
      order: 'position.asc',
    }, ['is_dated', 'date_order'], { fresh, accessToken }),
    selectMediaItems({
      collection_id: 'eq.' + collection.id,
      library_id: 'eq.' + library.id,
      type: mediaTypeFilter,
      order: 'created_at.asc',
    }, { fresh, accessToken }),
  ]);
  const activeShelves = shelves.filter((shelf) => !shelf.deleted_at);
  const localMemberships = activeShelves.length ? await supabaseSelect(query('shelf_media_items', {
    shelf_id: 'in.(' + activeShelves.map((shelf) => shelf.id).join(',') + ')',
    select: 'shelf_id,media_item_id,position',
  }), { fresh, accessToken }) : [];
  const homeIds = new Set(homeItems.map((item) => item.id));
  const linkedIds = [...new Set(localMemberships.map((row) => row.media_item_id).filter((id) => !homeIds.has(id)))];
  const linkedItems = linkedIds.length ? await selectMediaItems({
    id: 'in.(' + linkedIds.join(',') + ')', collection_id: 'eq.' + collection.id, type: mediaTypeFilter, deleted_at: 'is.null', order: 'created_at.asc',
  }, { fresh, accessToken }) : [];
  const rawMediaItems = [...homeItems, ...linkedItems];
  const mediaItems = rawMediaItems.length ? await selectEffectiveMediaItems(
    rawMediaItems.map((item) => item.id),
    { id: 'in.(' + rawMediaItems.map((item) => item.id).join(',') + ')', collection_id: 'eq.' + collection.id, type: mediaTypeFilter, order: 'created_at.asc' },
    { fresh, accessToken, cataloguePreview: options.cataloguePreview, identityPreview: options.identityPreview },
  ) : [];
  const mediaIds = mediaItems.map((item) => item.id);
  const memberships = mediaIds.length ? await supabaseSelect(query('shelf_media_items', {
    media_item_id: 'in.(' + mediaIds.join(',') + ')',
    select: 'shelf_id,media_item_id,position', order: 'position.asc',
  }), { fresh, accessToken }) : [];
  const interests = mediaIds.length ? await supabaseSelect(query('media_interest', {
    media_item_id: 'in.(' + mediaIds.join(',') + ')', select: 'media_item_id,user_id',
  }), { fresh, accessToken }) : [];
  const reactions = accessToken ? await supabaseSelect(query('media_reactions', {
    select: 'user_id,kind,work_key,state',
  }), { fresh, accessToken }) : [];
  const workKeys = new Set(mediaItems.map(mediaReactionIdentity));
  const visibleReactions = reactions.filter((row) => workKeys.has(row.work_key));
  const profileIds = [...new Set([
    ...interests.map((row) => row.user_id),
    ...visibleReactions.map((row) => row.user_id),
    ...mediaItems.map((row) => row.contributor_id).filter(Boolean),
  ])];
  const publicProfiles = profileIds.length ? await supabaseSelect(query('public_profiles', {
    id: 'in.(' + profileIds.join(',') + ')', select: 'id,username,display_name',
  }), { fresh, accessToken }) : [];
  return { shelves, mediaItems, memberships, interests, publicProfiles, reactions: visibleReactions };
}

// The library RPC includes the collection and library metadata. With a known
// collection, the web can sometimes use that single response for startup.
async function loadKnownLibrary({ collectionId, libraryId, section, fresh, accessToken, cataloguePreview = false, identityPreview = false }) {
  const payload = await supabaseRpc('load_collection_library', {
    target_collection_id: collectionId,
    target_library_id: libraryId,
    ...(cataloguePreview ? { catalogue_preview: true } : {}),
    ...(identityPreview ? { identity_preview: true } : {}),
  }, { fresh, accessToken });
  if (payload?.collection?.id !== collectionId || !payload.library
    || !Array.isArray(payload.libraries) || !Array.isArray(payload.shelves)
    || !Array.isArray(payload.media || payload.mediaItems) || !Array.isArray(payload.memberships)) return null;

  const libraries = payload.libraries.map(normalizeLibrary);
  const expectedId = libraryId
    || libraries.find((library) => library.type === section && library.protected)?.id
    || libraries.find((library) => library.type === section)?.id;
  const selected = chooseLibrary(libraries, expectedId);
  // A stale remembered ID or a server-selected default can disagree with the
  // client. Let the regular compatibility path choose in those cases.
  if (!selected || selected.id !== payload.library.id || (libraryId && libraryId !== selected.id)) return null;

  return mapLibraryPayload(payload.collection, payload, libraries, selected, section);
}

function mapLibraryPayload(collection, payload, libraries, chosenLibrary, section) {
  const selectedLibrary = payload.library || chosenLibrary;
  return mapSnapshot(
    payload.collection || collection,
    payload.shelves || [], payload.media || payload.mediaItems || [], payload.memberships || [],
    payload.interests || [], payload.profiles || payload.publicProfiles || [], payload.reactions || [],
    selectedLibrary ? [selectedLibrary.type] : [section],
    payload.libraries || libraries, selectedLibrary, payload.legacy_reaction_identity === true,
  );
}

export async function loadCollectionFromSupabase({ collectionId, libraryId = null, section = 'screen', fresh = false, accessToken, preferLibraryRpc = false, cataloguePreview = false, identityPreview = false } = {}) {
  if (preferLibraryRpc && collectionId && (libraryId || section === 'screen')) {
    const snapshot = await loadKnownLibrary({ collectionId, libraryId, section, fresh, accessToken, cataloguePreview, identityPreview }).catch(() => null);
    if (snapshot) return snapshot;
  }
  const collectionFilter = {
    ...(collectionId ? { id: 'eq.' + collectionId } : { slug: 'eq.kits-collection' }),
    limit: '1',
  };
  let collections;
  try {
    collections = await supabaseSelect(query('collections', { ...collectionFilter, select: 'id,owner_id,title,description,book_description,game_description,updated_at' }), { fresh, accessToken });
  } catch {
    try {
      collections = await supabaseSelect(query('collections', { ...collectionFilter, select: 'id,owner_id,title,description,updated_at' }), { fresh, accessToken });
    } catch {
      collections = await supabaseSelect(query('collections', { ...collectionFilter, select: 'id,owner_id,title,updated_at' }), { fresh, accessToken });
    }
  }

  const collection = collections[0];
  if (!collection) return null;

  let libraries = [];
  if (libraryId !== undefined) {
    try {
      libraries = await loadCollectionLibraries({ collectionId: collection.id, fresh, accessToken });
    } catch {
      // The section fallback keeps pre-library local databases usable.
    }
  }
  const sectionLibraryId = !libraryId ? libraries.find((library) => library.type === section && library.protected)?.id
    || libraries.find((library) => library.type === section)?.id : null;
  const chosenLibrary = chooseLibrary(libraries, libraryId || sectionLibraryId);
  let payload;
  if (chosenLibrary) {
    try {
      payload = await supabaseRpc('load_collection_library', {
        target_collection_id: collection.id,
        target_library_id: chosenLibrary.id,
        ...(cataloguePreview ? { catalogue_preview: true } : {}),
        ...(identityPreview ? { identity_preview: true } : {}),
      }, { fresh, accessToken });
      if (payload?.libraries) libraries = payload.libraries.map(normalizeLibrary);
    } catch (error) {
      if (error?.code !== 'PGRST202') throw error;
      if (import.meta.env.DEV) console.warn('[Media Room] load_collection_library RPC failed; using the slower direct fallback.', error);
      payload = await loadLibraryDirect(collection, chosenLibrary, { fresh, accessToken, cataloguePreview, identityPreview });
    }
  } else {
    try {
      payload = await supabaseRpc('load_collection_section', {
        target_collection_id: collection.id,
        target_section: section,
        ...(cataloguePreview ? { catalogue_preview: true } : {}),
        ...(identityPreview ? { identity_preview: true } : {}),
      }, { fresh, accessToken });
    } catch (error) {
      if (error?.code !== 'PGRST202') throw error;
      if (import.meta.env.DEV) console.warn('[Media Room] load_collection_section RPC failed; using the slower direct fallback.', error);
      payload = await loadSectionDirect(collection, section, { fresh, accessToken });
    }
  }
  if (!payload) return null;
  return mapLibraryPayload(collection, payload, libraries, chosenLibrary, section);
}

export async function loadMediaDetails({ mediaItemId, fresh = false, accessToken, cataloguePreview = false, identityPreview = false } = {}) {
  try {
    const details = await supabaseRpc('load_effective_media_details', {
      target_media_item_id: mediaItemId,
      ...(cataloguePreview ? { catalogue_preview: true } : {}),
      ...(identityPreview ? { identity_preview: true } : {}),
    }, { fresh, accessToken });
    if (details) return { ...details, details_loaded: true };
    return null;
  } catch (error) {
    if (error?.code !== 'PGRST202') throw error;
  }
  const rows = await selectWithOptionalColumn('media_items', { id: 'eq.' + mediaItemId, select: MEDIA_DETAIL_SELECT, limit: '1' }, 'external_ids', { fresh, accessToken });
  return rows[0] ? { ...rows[0], details_loaded: true } : null;
}

export async function loadSectionDetails({ collectionId, section, libraryId = null, fresh = false, accessToken, cataloguePreview = false, identityPreview = false } = {}) {
  try {
    const rows = await supabaseRpc('load_effective_section_details', {
      target_collection_id: collectionId,
      target_section: libraryId ? null : section,
      target_library_id: libraryId || null,
      ...(cataloguePreview ? { catalogue_preview: true } : {}),
      ...(identityPreview ? { identity_preview: true } : {}),
    }, { fresh, accessToken });
    if (Array.isArray(rows)) return rows;
  } catch (error) {
    if (error?.code !== 'PGRST202') throw error;
  }
  return selectWithOptionalColumn('media_items', {
    collection_id: 'eq.' + collectionId,
    ...(libraryId ? { library_id: 'eq.' + libraryId } : { type: sectionMediaFilter(section) }),
    select: MEDIA_DETAIL_SELECT,
  }, 'external_ids', { fresh, accessToken });
}

async function loadMainWatchlistMirrors(collectionIds, options) {
  if (!collectionIds.length) return { shelves: [], memberships: [] };
  let filmLibraryIds = [];
  try {
    filmLibraryIds = (await supabaseSelect(query('libraries', {
      collection_id: 'in.(' + collectionIds.join(',') + ')',
      type: 'eq.screen', deleted_at: 'is.null', select: 'id',
    }), options)).map((library) => library.id);
  } catch {
    // Pre-library databases continue through the section compatibility query.
  }
  const loadShelves = async () => {
    try {
      return await selectWithOptionalColumn('shelves', {
        collection_id: 'in.(' + collectionIds.join(',') + ')',
        ...(filmLibraryIds.length ? { library_id: 'in.(' + filmLibraryIds.join(',') + ')' } : {}),
        show_in_main_watchlist: 'eq.true',
        section: 'eq.screen',
        deleted_at: 'is.null',
        select: 'id,collection_id,library_id,section,name,subtitle,is_queue_list,is_reading_list,is_numbered,position,deleted_at,show_in_main_watchlist,main_watchlist_position,is_required',
        order: 'main_watchlist_position.asc',
      }, ['is_dated', 'date_order'], options);
    } catch {
      try {
        return await supabaseSelect(query('shelves', {
          collection_id: 'in.(' + collectionIds.join(',') + ')',
          ...(filmLibraryIds.length ? { library_id: 'in.(' + filmLibraryIds.join(',') + ')' } : {}),
          show_in_main_watchlist: 'eq.true', section: 'eq.screen', deleted_at: 'is.null',
          select: 'id,collection_id,library_id,section,name,subtitle,position,deleted_at,show_in_main_watchlist,main_watchlist_position,is_required',
          order: 'main_watchlist_position.asc',
        }), options);
      } catch {
        return supabaseSelect(query('shelves', {
          collection_id: 'in.(' + collectionIds.join(',') + ')', section: 'eq.screen', name: 'eq.Watchlist', deleted_at: 'is.null',
          select: 'id,collection_id,section,name,position,deleted_at',
        }), options);
      }
    }
  };
  const shelves = await loadShelves();
  const shelfIds = shelves.map((shelf) => shelf.id);
  const memberships = shelfIds.length ? await supabaseSelect(query('shelf_media_items', {
    shelf_id: 'in.(' + shelfIds.join(',') + ')',
    select: 'shelf_id,media_item_id,position',
    order: 'position.asc',
  }), options) : [];
  return { shelves, memberships };
}

function buildMainWatchlistSnapshot({
  collections, shelves, memberships, publicProfiles, reactions, allInterestRows, mediaItems, allowedOwnerIds,
}) {
  if (!collections.length) return null;
  const visibleProfileIds = new Set(publicProfiles.map((profile) => profile.id));
  const scopedProfileIds = allowedOwnerIds
    ? new Set(collections.map((collection) => collection.owner_id))
    : visibleProfileIds;
  const shelfById = new Map(shelves.map((shelf) => [shelf.id, shelf]));
  const mediaById = new Map(mediaItems.map((item) => [item.id, item]));
  const mirroredMemberships = memberships.filter((membership) => {
    const shelf = shelfById.get(membership.shelf_id);
    const item = mediaById.get(membership.media_item_id);
    if (!shelf || !item) return false;
    if (shelf.section === 'screen') return item.type === 'film' || item.type === 'television';
    return item.type === shelf.section;
  });
  const mirroredMediaIds = new Set(mirroredMemberships.map((membership) => membership.media_item_id));
  const mirroredMediaItems = mediaItems.filter((item) => mirroredMediaIds.has(item.id));
  const allMediaItems = mediaItems;
  const scopedReactions = reactions.filter(
    (reaction) =>
      scopedProfileIds.has(reaction.user_id) &&
      (!reaction.state || reaction.state === 'active'),
  );
  const interests = buildPriorityStampInterests(allMediaItems, scopedReactions);
  const collectionById = new Map(collections.map((collection) => [collection.id, collection]));
  const profileNameById = new Map(publicProfiles.map((profile) => [profile.id, profile.display_name || profile.username]));
  const collectionOrder = new Map(collections.map((collection, index) => [collection.id, index]));
  const mainPosition = (shelf) => {
    const position = Number(shelf.main_watchlist_position ?? shelf.position);
    return Number.isFinite(position) ? position : Number.MAX_SAFE_INTEGER;
  };
  const collectionMainPosition = new Map();
  for (const shelf of shelves) {
    const current = collectionMainPosition.get(shelf.collection_id) ?? Number.MAX_SAFE_INTEGER;
    collectionMainPosition.set(shelf.collection_id, Math.min(current, mainPosition(shelf)));
  }
  const groupedShelves = [...shelves].sort((a, b) => {
    const collectionDifference = (collectionMainPosition.get(a.collection_id) ?? Number.MAX_SAFE_INTEGER)
      - (collectionMainPosition.get(b.collection_id) ?? Number.MAX_SAFE_INTEGER);
    if (collectionDifference) return collectionDifference;
    if (a.collection_id !== b.collection_id) return (collectionOrder.get(a.collection_id) ?? 0) - (collectionOrder.get(b.collection_id) ?? 0);
    return mainPosition(a) - mainPosition(b) || Number(a.position || 0) - Number(b.position || 0) || a.name.localeCompare(b.name);
  });
  const { demandByMediaId, watchlistedByMediaId, virtualMediaItems } = buildTopmostWatchlistItems(
    allMediaItems, collections, interests, publicProfiles, mirroredMediaIds,
  );
  const virtualShelf = {
    id: 'main-priority-watchlist', section: 'screen', name: 'Watchlist', subtitle: 'Priority picks and titles wanted by more than one person.',
    owner_name: 'Main', position: -1, deleted_at: null, virtual: true,
  };
  const virtualMemberships = virtualMediaItems.map((item, index) => ({ shelf_id: virtualShelf.id, media_item_id: item.id, position: (index + 1) * 1000 }));
  const snapshot = mapSnapshot(
    { id: 'main-watchlist', owner_id: null, title: 'Main Watchlist', description: 'Every selected shelf, mirrored live from its owner’s collection.', updated_at: new Date().toISOString() },
    [virtualShelf, ...groupedShelves.map((shelf) => {
      const collection = collectionById.get(shelf.collection_id);
      const ownerName = collection?.title?.replace(/[’']s Collection$/i, '') || 'Member';
      return { ...shelf, section: 'screen', source_section: shelf.section, source_collection_id: shelf.collection_id, source_owner_id: collection?.owner_id, source_owner_name: profileNameById.get(collection?.owner_id), owner_name: ownerName, owner_note: collection?.description || SECTION_NOTE_DEFAULTS.screen, position: shelf.main_watchlist_position ?? shelf.position };
    })],
    [...new Map([...mirroredMediaItems, ...virtualMediaItems].map((item) => [item.id, item])).values()],
    [...mirroredMemberships, ...virtualMemberships],
    interests,
    publicProfiles,
    scopedReactions,
    ['screen'],
  );
  const collectionOwnerNames = Object.fromEntries(collections.flatMap(({ id, owner_id }) => {
    const name = profileNameById.get(owner_id)?.trim();
    return name ? [[id, name]] : [];
  }));
  const collectionOwnerIds = Object.fromEntries(collections.map(({ id, owner_id }) => [id, owner_id]));
  const profileById = new Map(publicProfiles.map((profile) => [profile.id, profile]));
  const reactionsByWork = {};
  for (const reaction of scopedReactions) {
    if (reaction.state && reaction.state !== 'active') continue;
    const person = profileById.get(reaction.user_id);
    if (!person) continue;
    const keys = [reaction.title_id ? `canonical:${reaction.title_id}` : reaction.work_key].filter(Boolean);
    for (const key of keys) {
      const current = reactionsByWork[key] || (reactionsByWork[key] = { like: [], priority: [] });
      if (current[reaction.kind] && !current[reaction.kind].some((entry) => entry.id === person.id)) {
        current[reaction.kind].push(person);
      }
    }
  }
  return { ...snapshot, collectionOwnerNames, collectionOwnerIds, reactionsByWork, mainWatchlist: true, media: snapshot.media.map((item) => {
    const watchDemand = demandByMediaId.get(item.database_id) || [];
    const watchlistedBy = watchlistedByMediaId.get(item.database_id) || [];
    return {
      ...item,
      watchDemand,
      watchlistedBy,
      demandCount: qualifyingInterestCount(watchDemand.length, item.priorities?.length || 0),
    };
  }) };
}

export async function loadMainWatchlistFromSupabase({ fresh = false, accessToken, ownerIds, clubId, cataloguePreview = false, identityEnabled = false, identityPreview = false, signal } = {}) {
  const allowedOwnerIds = Array.isArray(ownerIds) ? new Set(ownerIds) : null;
  const scopedOwnerIds = allowedOwnerIds ? [...allowedOwnerIds] : null;
  const options = { fresh, accessToken, signal };
  if (accessToken && (identityEnabled || identityPreview) && scopedOwnerIds?.length) {
    let context = null;
    const args = {
      target_owner_ids: scopedOwnerIds,
      ...(cataloguePreview ? { catalogue_preview: true } : {}),
      ...(identityPreview ? { identity_preview: true } : {}),
    };
    if (clubId) {
      try {
        context = await supabaseRpc('load_club_main_watchlist_context', {
          ...args, catalogue_preview: cataloguePreview, identity_preview: identityPreview, target_club_id: clubId,
        }, options);
      } catch (error) {
        if (error?.code !== 'PGRST202') throw error;
      }
    }
    if (!context) {
      try {
        context = await supabaseRpc('load_club_main_watchlist_context', args, options);
      } catch (error) {
        if (error?.code !== 'PGRST202') throw error;
      }
    }
    if (context) {
      return context.collections?.length
        ? buildMainWatchlistSnapshot({
          collections: context.collections,
          shelves: context.shelves || [],
          memberships: context.memberships || [],
          publicProfiles: context.profiles || [],
          reactions: context.reactions || [],
          allInterestRows: context.interests || [],
          mediaItems: context.media || [],
          allowedOwnerIds,
        })
        : null;
    }
  }
  const collectionsRequest = loadPublicCollections({ ...options, ownerIds: scopedOwnerIds });
  // Mirrored shelf membership depends on the collections and shelves, but can
  // load while the independent profile, reaction and interest reads are running.
  const [collections, { shelves, memberships }, publicProfiles, reactions, allInterestRows] = await Promise.all([
    collectionsRequest,
    collectionsRequest.then((rows) => loadMainWatchlistMirrors(rows.map(({ id }) => id), options)),
    supabaseSelect(query('public_profiles', {
      ...(scopedOwnerIds?.length ? { id: 'in.(' + scopedOwnerIds.join(',') + ')' } : {}),
      select: 'id,username,display_name',
    }), options),
    accessToken ? supabaseSelect(query('media_reactions', {
      ...(scopedOwnerIds?.length ? { user_id: 'in.(' + scopedOwnerIds.join(',') + ')' } : {}),
      select: 'user_id,kind,work_key,state',
    }), options) : Promise.resolve([]),
    supabaseSelect(query('media_interest', {
      ...(scopedOwnerIds?.length ? { user_id: 'in.(' + scopedOwnerIds.join(',') + ')' } : {}),
      select: 'media_item_id,user_id',
    }), options),
  ]);
  if (!collections.length) return null;
  const collectionIds = collections.map(({ id }) => id);
  const visibleProfileIds = new Set(publicProfiles.map((profile) => profile.id));
  const scopedProfileIds = allowedOwnerIds
    ? new Set(collections.map((collection) => collection.owner_id))
    : visibleProfileIds;
  const interestRows = allInterestRows
    .filter((interest) => scopedProfileIds.has(interest.user_id));
  const mediaIds = [...new Set([...memberships.map((membership) => membership.media_item_id), ...interestRows.map((interest) => interest.media_item_id)])];
  const mediaItems = mediaIds.length ? await selectEffectiveMediaItems(mediaIds, {
    id: 'in.(' + mediaIds.join(',') + ')',
    collection_id: 'in.(' + collectionIds.join(',') + ')',
    deleted_at: 'is.null',
    order: 'created_at.asc',
  }, { ...options, cataloguePreview, identityPreview }) : [];
  return buildMainWatchlistSnapshot({
    collections, shelves, memberships, publicProfiles, reactions, allInterestRows, mediaItems, allowedOwnerIds,
  });
}

export async function loadViewerScreenRatings({ collectionId, accessToken, cataloguePreview = false, identityEnabled = false, identityPreview = false, signal } = {}) {
  if (!collectionId || !accessToken) return [];
  const options = { fresh: true, accessToken, signal };
  const libraries = await supabaseSelect(query('libraries', {
    collection_id: 'eq.' + collectionId,
    type: 'eq.screen',
    deleted_at: 'is.null',
    select: 'id',
  }), options);
  const libraryIds = (libraries || []).map((library) => library.id).filter(Boolean);
  if (!libraryIds.length) return [];
  const rows = await selectWithOptionalColumn('media_items', {
    collection_id: 'eq.' + collectionId,
    library_id: 'in.(' + libraryIds.join(',') + ')',
    type: 'in.(film,television)',
    deleted_at: 'is.null',
    star_rating: 'not.is.null',
    select: 'id,type,title,year,star_rating',
  }, 'external_ids', options);
  if ((identityEnabled || identityPreview || cataloguePreview) && rows.length) {
    try {
      const effectiveRows = await supabaseRpc('load_effective_media_items', {
        target_media_item_ids: rows.map((row) => row.id),
        ...(cataloguePreview ? { catalogue_preview: true } : {}),
        ...(identityPreview ? { identity_preview: true } : {}),
      }, options);
      if (Array.isArray(effectiveRows)) return effectiveRows;
    } catch (error) {
      if (error?.code !== 'PGRST202') throw error;
    }
  }
  return rows;
}

export const loadKitCollectionFromSupabase = (options) => loadCollectionFromSupabase(options);
