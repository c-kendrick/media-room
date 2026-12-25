// Deploy with: supabase functions deploy enrich-details
// Protected secrets: TMDB_API_KEY, RAWG_API_KEY; GOOGLE_BOOKS_API_KEY is optional.
import { createClient, type SupabaseClient } from 'https://esm.sh/@supabase/supabase-js@2';
import { enrichmentDraft } from '../_shared/enrichment-draft.ts';
import { loadEnrichmentItems, saveBlankEnrichment } from '../_shared/enrichment-store.ts';
import { getTmdbTitle, isTmdbItemId, searchTmdbTitles, tmdbItemFields } from '../_shared/tmdb-title-search.ts';
import { getOpenLibraryWork, isOpenLibraryWorkId, openLibraryWorkId, searchOpenLibraryWorks } from '../_shared/open-library-work.ts';
import { getRawgGame, isRawgGameId, rawgGameId, searchRawgGames } from '../_shared/rawg-game.ts';
import { tmdbShelfClassification } from '../_shared/tmdb-shelf-metadata.ts';

const cors = { 'Access-Control-Allow-Origin': '*', 'Access-Control-Allow-Headers': 'authorization, apikey, content-type' };
const json = (value: unknown, status = 200, headers: Record<string, string> = {}) => new Response(JSON.stringify(value), { status, headers: { ...cors, 'Content-Type': 'application/json', ...headers } });
const normalized = (value: unknown) => String(value || '').trim().toLocaleLowerCase().replace(/[^a-z0-9]+/g, ' ').trim();
const yearFrom = (value: unknown) => {
  const year = String(value || '').slice(0, 4);
  return /^[1-9][0-9]{3}$/.test(year) ? Number(year) : null;
};

type MediaType = 'film' | 'television' | 'book' | 'game';
type Details = { year?: number | null; creator?: string | null; director?: string | null; description?: string | null; format?: string | null; platforms?: string[]; genres?: string[]; runtime?: number | null };
type MediaItem = Details & { id: string; collection_id: string; type: MediaType; title: string; contributor_id?: string | null; contributed_to_shelf_id?: string | null; external_ids?: Record<string, unknown> };
type ProviderItem = Pick<MediaItem, 'type' | 'title' | 'year' | 'external_ids'>;
type Candidate = { id: string | number; title: string; year: number | null; provider: string; details: Details; year_fallback?: boolean };
type TmdbEndpoint = 'movie' | 'tv';
type TmdbMatch = { id: number; title?: string; name?: string; release_date?: string; first_air_date?: string };
const writableFields = ['year', 'creator', 'director', 'description', 'format', 'platforms', 'genres', 'runtime'] as const;
const openLibraryDetailFields = ['year', 'creator', 'description'] as const;
const descriptiveProviderFields = [...openLibraryDetailFields, 'genres'] as const;
const gameDetailFields = [...descriptiveProviderFields, 'platforms'] as const;
const isBlank = (value: unknown) => value === null || value === undefined || value === '' || (Array.isArray(value) && value.length === 0);

function hasMissingProviderDetails(item: MediaItem) {
  const hasBlank = (fields: readonly (typeof writableFields)[number][]) => fields.some((field) => isBlank(item[field]));
  if (item.type === 'book') {
    return hasBlank(openLibraryWorkId(item.external_ids) ? openLibraryDetailFields : descriptiveProviderFields);
  }
  if (item.type === 'game') {
    return hasBlank(rawgGameId(item.external_ids) ? descriptiveProviderFields : gameDetailFields);
  }
  return hasBlank(writableFields);
}

async function enforceRateLimit(client: SupabaseClient, action: string) {
  const { data, error } = await client.rpc('claim_enrichment_request', { target_action: action });
  if (error) return json({ error: 'Enrichment limits are not available. Apply the latest Supabase migration and try again.' }, 503);
  const retryAfter = Number(data?.retry_after) || 0;
  if (data?.allowed === false) return json({ error: `Please wait ${retryAfter} seconds before enriching again.`, retry_after: retryAfter }, 429, { 'Retry-After': String(retryAfter) });
  return null;
}

async function canEnrichMediaItem(client: SupabaseClient, item: MediaItem, userId: string, isAdmin: boolean) {
  const { data: collection } = await client.from('collections').select('owner_id').eq('id', item.collection_id).single();
  if (!collection) return false;
  if (collection.owner_id === userId || isAdmin) return true;
  if (item.contributor_id !== userId || !item.contributed_to_shelf_id) return false;
  const [{ data: collaborationActive, error: collaborationError }, { data: membershipValid, error: membershipError }] = await Promise.all([
    client.rpc('shelf_collaboration_is_active', { target_shelf_id: item.contributed_to_shelf_id, target_user_id: userId }),
    client.rpc('collaborative_media_membership_is_valid', { target_media_item_id: item.id, target_shelf_id: item.contributed_to_shelf_id, target_user_id: userId }),
  ]);
  return !collaborationError && !membershipError && collaborationActive === true && membershipValid === true;
}

async function tmdbSearch(key: string, endpoint: TmdbEndpoint, title: string, year?: number | null): Promise<TmdbMatch[]> {
  const yearName = endpoint === 'tv' ? 'first_air_date_year' : 'primary_release_year';
  const yearQuery = year ? `&${yearName}=${year}` : '';
  const response = await fetch(`https://api.themoviedb.org/3/search/${endpoint}?api_key=${encodeURIComponent(key)}&query=${encodeURIComponent(title)}${yearQuery}`, { signal: AbortSignal.timeout(6_000) });
  if (!response.ok) throw new Error('TMDB search failed');
  return (await response.json()).results || [];
}

async function tmdbEndpointMatches(key: string, endpoint: TmdbEndpoint, item: ProviderItem, manualReview: boolean) {
  const strict = await tmdbSearch(key, endpoint, item.title, item.year);
  if (!item.year) return strict.map((match) => ({ match, yearFallback: false }));
  if (manualReview) {
    const broad = await tmdbSearch(key, endpoint, item.title);
    const seen = new Set(strict.map((match: { id: number }) => match.id));
    return [
      ...strict.map((match) => ({ match, yearFallback: false })),
      ...broad.filter((match) => !seen.has(match.id)).map((match) => ({ match, yearFallback: true })),
    ];
  }
  if (strict.length) return strict.map((match) => ({ match, yearFallback: false }));
  return (await tmdbSearch(key, endpoint, item.title)).map((match) => ({ match, yearFallback: true }));
}

async function tmdbCandidates(item: ProviderItem, manualReview = false): Promise<Candidate[]> {
  const key = Deno.env.get('TMDB_API_KEY');
  if (!key) throw new Error('TMDB_API_KEY is not configured');
  const preferred: TmdbEndpoint = item.type === 'television' ? 'tv' : 'movie';
  const endpoints: TmdbEndpoint[] = manualReview ? [preferred, preferred === 'tv' ? 'movie' : 'tv'] : [preferred];
  const matches = (await Promise.all(endpoints.map(async (endpoint) => ({ endpoint, matches: await tmdbEndpointMatches(key, endpoint, item, manualReview) })))).flatMap(({ endpoint, matches: endpointMatches }) => {
    const strictMatches = endpointMatches.filter(({ yearFallback }) => !yearFallback).slice(0, 2);
    const selected = manualReview && item.year
      ? [...strictMatches, ...endpointMatches.filter(({ yearFallback }) => yearFallback).slice(0, 4 - strictMatches.length)]
      : endpointMatches.slice(0, 4);
    return selected.map(({ match, yearFallback }) => ({ endpoint, match, yearFallback }));
  });
  return Promise.all(matches.map(async ({ endpoint, match, yearFallback }) => {
    const response = await fetch(`https://api.themoviedb.org/3/${endpoint}/${match.id}?api_key=${encodeURIComponent(key)}&append_to_response=credits`, { signal: AbortSignal.timeout(6_000) });
    if (!response.ok) throw new Error('TMDB details failed');
    const detail = await response.json();
    const year = yearFrom(match.release_date || match.first_air_date);
    return {
      id: endpoint + ':' + match.id, title: match.title || match.name || '', year,
      provider: endpoint === 'movie' ? 'TMDB Film' : 'TMDB Television', year_fallback: yearFallback,
      details: tmdbItemFields(detail, endpoint, year),
    };
  }));
}

async function googleBookCandidates(item: ProviderItem): Promise<Candidate[]> {
  const key = Deno.env.get('GOOGLE_BOOKS_API_KEY');
  const keyPart = key ? `&key=${encodeURIComponent(key)}` : '';
  const response = await fetch(`https://www.googleapis.com/books/v1/volumes?q=${encodeURIComponent(`intitle:${item.title}`)}&maxResults=8&printType=books${keyPart}`, { signal: AbortSignal.timeout(6_000) });
  if (!response.ok) throw new Error('Google Books search failed');
  return ((await response.json()).items || []).map((result: { id: string; volumeInfo?: { title?: string; publishedDate?: string; authors?: string[]; description?: string; categories?: string[]; pageCount?: number } }) => {
    const book = result.volumeInfo || {};
    return { id: result.id, title: book.title || '', year: yearFrom(book.publishedDate), provider: 'Google Books', details: { year: yearFrom(book.publishedDate), creator: book.authors?.join(', ') || null, description: book.description || null, genres: book.categories || [] } };
  });
}

async function rawgCandidates(item: ProviderItem, manualReview: boolean): Promise<Candidate[]> {
  const key = Deno.env.get('RAWG_API_KEY');
  if (!key) throw new Error('RAWG_API_KEY is not configured');
  const exactId = rawgGameId(item.external_ids);
  let ids = exactId ? [exactId] : [];
  if (!exactId) {
    const matches = await searchRawgGames(item.title, key);
    if (manualReview) {
      ids = matches.map(({ rawg_game_id }) => rawg_game_id);
    } else {
      const match = uniqueTitleMatch(item, matches);
      if (match) ids = [match.rawg_game_id];
    }
  }
  const games = await Promise.all(ids.map((id) => getRawgGame(id, key)));
  return games.flatMap((game) => game ? [{
    id: game.rawg_game_id, title: game.title, year: game.year, provider: 'RAWG',
    details: exactId ? game.details : { ...game.details, platforms: game.platforms },
  }] : []);
}

async function bookCandidates(item: ProviderItem): Promise<Candidate[]> {
  const workId = openLibraryWorkId(item.external_ids);
  if (!workId) return googleBookCandidates(item);
  const work = await getOpenLibraryWork(workId);
  return work ? [{ ...work, id: workId, provider: 'Open Library' }] : [];
}

function providerCandidates(item: ProviderItem, manualReview = false) {
  if (item.type === 'book') return bookCandidates(item);
  if (item.type === 'game') return rawgCandidates(item, manualReview);
  return tmdbCandidates(item, manualReview);
}

function blankOnly(item: MediaItem, candidate: Candidate) {
  const changes: Details = {};
  for (const field of writableFields) {
    const next = candidate.details?.[field];
    if (isBlank(item[field]) && !isBlank(next)) (changes as Record<string, unknown>)[field] = next;
  }
  return changes;
}

function confidentCandidate(item: MediaItem, candidates: Candidate[]) {
  if ((item.type === 'book' && openLibraryWorkId(item.external_ids)) || (item.type === 'game' && rawgGameId(item.external_ids))) {
    return candidates[0] || null;
  }
  return uniqueTitleMatch(item, candidates);
}

function uniqueTitleMatch<T extends { title: string; year: number | null; year_fallback?: boolean }>(
  item: ProviderItem, candidates: T[],
) {
  const normalize = item.type === 'game'
    ? (value: string) => value.normalize('NFKC').toLowerCase().replace(/[^\p{L}\p{N}]+/gu, ' ').trim()
    : normalized;
  const title = normalize(item.title);
  if (!title && item.type === 'game') return null;
  const exact = candidates.filter((candidate) => normalize(candidate.title) === title
    && (!item.year || candidate.year === item.year || (item.type !== 'game' && !candidate.year))
    && !(candidate.year_fallback && item.year && candidate.year !== item.year));
  return exact.length === 1 ? exact[0] : null;
}

async function cacheTitleShelfMetadata(result: NonNullable<Awaited<ReturnType<typeof getTmdbTitle>>>) {
  const serviceKey = Deno.env.get('SUPABASE_SERVICE_ROLE_KEY');
  if (!serviceKey) return;
  const { match, detail } = result;
  const service = createClient(Deno.env.get('SUPABASE_URL')!, serviceKey);
  // Only cache the exact provider response. No user-supplied metadata or
  // collection data enters this shared cache, and editorial overrides are omitted.
  const { error } = await service.from('seasonal_media_metadata').upsert({
    work_key: match.type + ':tmdb:' + match.tmdb_id,
    tmdb_id: String(match.tmdb_id),
    ...tmdbShelfClassification(detail, new Date().toISOString()),
  }, { defaultToNull: false }).abortSignal(AbortSignal.timeout(2500));
  if (error) console.warn('Could not cache shelf metadata for the selected title.', error.code);
}

async function ensureCanonicalTmdbTitle(result: NonNullable<Awaited<ReturnType<typeof getTmdbTitle>>>): Promise<string | null> {
  const serviceKey = Deno.env.get('SUPABASE_SERVICE_ROLE_KEY');
  if (!serviceKey) return null;
  const { match, detail } = result;
  const service = createClient(Deno.env.get('SUPABASE_URL')!, serviceKey);
  const endpoint = match.type === 'film' ? 'movie' : 'tv';
  const original = endpoint === 'movie' ? detail.original_title : detail.original_name;
  const year = typeof match.year === 'number' && Number.isInteger(match.year) && match.year >= 1000 && match.year <= 9999 ? match.year : null;
  const runtime = typeof match.details?.runtime === 'number' && Number.isInteger(match.details.runtime) && match.details.runtime > 0 ? match.details.runtime : null;
  const canonicalDefaults: Record<string, unknown> = {
    title: match.title,
    year,
    director: match.details?.director || null,
    creator: match.details?.creator || null,
    description: match.details?.description || null,
    poster_url: match.poster_url || null,
    genres: Array.isArray(match.details?.genres) ? match.details.genres.filter((genre) => typeof genre === 'string') : [],
    runtime,
  };
  if (original && original !== match.title) canonicalDefaults.alternate_titles = [original];
  // Never promote user-supplied fields into canonical defaults; only provider data is registered.
  const { data, error } = await service.rpc('ensure_provider_canonical_title', {
    kind: match.type,
    provider_name: 'tmdb',
    provider_work_id: String(match.tmdb_id),
    canonical_defaults: canonicalDefaults,
    source_reference: `tmdb:${endpoint}:${match.tmdb_id}`,
  }).abortSignal(AbortSignal.timeout(2500));
  if (error) {
    if (error.code !== 'PGRST202') console.warn('Could not register canonical title for TMDB match.', error.code);
    return null;
  }
  return typeof data?.title_id === 'string' ? data.title_id : null;
}

Deno.serve(async (request) => {
  if (request.method === 'OPTIONS') return new Response('ok', { headers: cors });
  try {
    const authorization = request.headers.get('Authorization');
    if (!authorization) return json({ error: 'Sign in is required.' }, 401);
    const client = createClient(Deno.env.get('SUPABASE_URL')!, Deno.env.get('SUPABASE_ANON_KEY')!, { global: { headers: { Authorization: authorization } } });
    const { data: { user } } = await client.auth.getUser();
    if (!user) return json({ error: 'Session expired.' }, 401);
    const { data: profile } = await client.from('profiles').select('role,approved_at,rejected_at,deactivated_at').eq('id', user.id).single();
    if (!profile?.approved_at || profile.rejected_at || profile.deactivated_at) {
      return json({ error: 'An approved active account is required for enrichment.' }, 403);
    }
    const body = await request.json();
    const cataloguePreview = body.catalogue_preview === true;
    const gameLookup = body.game_title_query !== undefined || body.game_title_match !== undefined;
    if (gameLookup || body.book_title_query !== undefined || body.book_title_match !== undefined) {
      const type = gameLookup ? 'game' : 'book';
      const provider = gameLookup ? 'RAWG' : 'Open Library';
      const { error: gateError } = await client.rpc('search_canonical_titles', {
        search_query: '', target_types: [type], catalogue_preview: cataloguePreview,
      }).abortSignal(AbortSignal.timeout(2_500));
      if (gateError) return gateError.code === '42501'
        ? json({ error: 'Canonical titles are not enabled.' }, 403)
        : json({ error: 'Catalogue search is temporarily unavailable. Try again.' }, 503);

      const key = Deno.env.get('RAWG_API_KEY');
      if (gameLookup && !key) return json({ error: 'RAWG search is currently unavailable.' }, 503);
      const providerQuery = gameLookup ? body.game_title_query : body.book_title_query;
      if (providerQuery !== undefined) {
        const query = typeof providerQuery === 'string' ? providerQuery.trim() : '';
        if (!query || query.length > 300) return json({ error: 'Enter a title of up to 300 characters.' }, 400);
        const limited = await enforceRateLimit(client, 'poster-search');
        if (limited) return limited;
        try {
          return json({ matches: gameLookup ? await searchRawgGames(query, key!) : await searchOpenLibraryWorks(query) });
        } catch {
          return json({ error: provider + ' search is temporarily unavailable. Try again.' }, 503);
        }
      }

      const providerId = gameLookup ? body.game_title_match : body.book_title_match;
      const isValidId = gameLookup ? isRawgGameId(providerId) : isOpenLibraryWorkId(providerId);
      if (!isValidId) return json({ error: 'Choose a valid ' + provider + ' result.' }, 400);
      const limited = await enforceRateLimit(client, 'details-search');
      if (limited) return limited;
      try {
        const match = gameLookup ? await getRawgGame(providerId, key!) : await getOpenLibraryWork(providerId);
        if (!match) return json({ error: 'The selected title is no longer available from ' + provider + '.' }, 404);
        const service = createClient(Deno.env.get('SUPABASE_URL')!, Deno.env.get('SUPABASE_SERVICE_ROLE_KEY')!);
        const { data, error } = await service.rpc('ensure_provider_canonical_title', {
          kind: type,
          provider_name: gameLookup ? 'rawg' : 'open_library_work',
          provider_work_id: providerId,
          canonical_defaults: { title: match.title, poster_url: match.poster_url, ...match.details },
          source_reference: gameLookup ? 'rawg:/games/' + providerId : 'open-library:/works/OL' + providerId,
        }).abortSignal(AbortSignal.timeout(2_500));
        if (error || typeof data?.title_id !== 'string') throw new Error('Canonical registration failed.');
        return json({ match: { ...match, canonical_title_id: data.title_id } });
      } catch {
        return json({ error: 'The selected title could not be loaded. Try again.' }, 503);
      }
    }
    if (body.screen_title_query !== undefined || body.screen_title_match !== undefined) {
      const key = Deno.env.get('TMDB_API_KEY');
      if (!key) return json({ error: 'Title search is currently unavailable.' }, 503);
      if (body.screen_title_query !== undefined) {
        const query = typeof body.screen_title_query === 'string' ? body.screen_title_query.trim() : '';
        if (!query || query.length > 300) return json({ error: 'Enter a title of up to 300 characters.' }, 400);
        // The initial lookup lists titles and their posters. The exact detail
        // lookup uses the separate existing details budget.
        const limited = await enforceRateLimit(client, 'poster-search');
        if (limited) return limited;
        try { return json({ matches: await searchTmdbTitles(query, key) }); }
        catch { return json({ error: 'Title search is temporarily unavailable. Try again.' }, 503); }
      }
      const { type, tmdb_id: id } = body.screen_title_match || {};
      if ((type !== 'film' && type !== 'television') || !isTmdbItemId(id)) {
        return json({ error: 'Choose a valid film or television result.' }, 400);
      }
      const limited = await enforceRateLimit(client, 'details-search');
      if (limited) return limited;
      try {
        const result = await getTmdbTitle(type, id, key);
        if (!result) return json({ error: 'The selected title is no longer available.' }, 404);
        await cacheTitleShelfMetadata(result).catch(() => console.warn('Could not cache shelf metadata for the selected title.'));
        const canonicalTitleId = await ensureCanonicalTmdbTitle(result).catch(() => {
          console.warn('Could not register canonical title for the selected title.');
          return null;
        });
        return json({ match: canonicalTitleId ? { ...result.match, canonical_title_id: canonicalTitleId } : result.match });
      } catch { return json({ error: 'Details for the selected title could not be loaded. Try again.' }, 503); }
    }
    if (body.draft !== undefined) {
      const draft = enrichmentDraft(body.draft);
      if (!draft) return json({ error: 'Enter a valid title, media type, and optional year.' }, 400);
      const limited = await enforceRateLimit(client, 'details-search');
      if (limited) return limited;
      return json({ candidates: (await providerCandidates({ ...draft, external_ids: { open_library_work: body.draft.book_work_id, rawg_game: body.draft.rawg_game_id } }, true)).filter((candidate) => writableFields.some((field) => !isBlank(candidate.details[field]))).slice(0, 8) });
    }
    const isAdmin = profile?.role === 'admin';

    if (body.enrich_section) {
      if (!body.collection_id || !['screen', 'book', 'game'].includes(body.enrich_section)) return json({ error: 'Choose a valid collection section.' }, 400);
      const { data: collection } = await client.from('collections').select('id,owner_id').eq('id', body.collection_id).single();
      if (!collection || (collection.owner_id !== user.id && !isAdmin)) return json({ error: 'Only the collection owner or an administrator can enrich details.' }, 403);
      const types = body.enrich_section === 'screen' ? ['film', 'television'] : [body.enrich_section];
      let itemQuery = client.from('media_items').select('id,collection_id,library_id,type,title,year,creator,director,description,format,platforms,genres,runtime,external_ids,libraries!inner(deleted_at)').eq('collection_id', collection.id).in('type', types).is('deleted_at', null).is('libraries.deleted_at', null);
      if (body.library_id) itemQuery = itemQuery.eq('library_id', body.library_id);
      const { data: rows, error } = await itemQuery;
      if (error) return json({ error: error.message }, 400);
      const { items: effectiveRows, legacyOnly } = await loadEnrichmentItems(client, (rows || []) as MediaItem[], cataloguePreview);
      const targets = effectiveRows.filter(hasMissingProviderDetails).slice(0, 50);
      if (targets.length) {
        const limited = await enforceRateLimit(client, 'details-batch');
        if (limited) return limited;
      }
      const warnings = new Set<string>(); let enriched = 0;
      for (let index = 0; index < targets.length; index += 4) {
        const results = await Promise.all(targets.slice(index, index + 4).map(async (item: MediaItem) => {
          try { return { item, candidate: confidentCandidate(item, await providerCandidates(item)) }; }
          catch (providerError) { warnings.add(providerError instanceof Error ? providerError.message : 'Provider search failed'); return { item, candidate: null }; }
        }));
        for (const { item, candidate } of results) {
          if (!candidate) continue;
          const changes = blankOnly(item, candidate);
          if (!Object.keys(changes).length) continue;
          const saved = await saveBlankEnrichment(client, item, changes, cataloguePreview, legacyOnly);
          if (saved.error) warnings.add('Some item details could not be saved.');
          else if (Object.keys(saved.applied).length) enriched += 1;
        }
      }
      return json({ enriched, reviewed: targets.length, unmatched: targets.length - enriched, warnings: [...warnings] });
    }

    const { data: item, error } = await client.from('media_items').select('id,collection_id,type,title,year,creator,director,description,format,platforms,genres,runtime,external_ids,contributor_id,contributed_to_shelf_id,libraries!inner(deleted_at)').is('libraries.deleted_at', null).is('deleted_at', null).eq('id', body.media_item_id).single();
    if (error || !item) return json({ error: 'Media item was not found.' }, 404);
    if (!await canEnrichMediaItem(client, item, user.id, isAdmin)) return json({ error: 'Only the collection owner, an administrator, or the active collaborator who added this item can enrich its details.' }, 403);
    const { items: [effectiveItem], legacyOnly } = await loadEnrichmentItems(client, [item as MediaItem], cataloguePreview);
    if (!effectiveItem) return json({ error: 'Media item was not found.' }, 404);
    if (body.candidate) {
      const changes = blankOnly(effectiveItem, body.candidate);
      if (!Object.keys(changes).length) return json({ applied: {}, affected_item_ids: [], affected_library_ids: [] });
      const { error: saveError, ...saved } = await saveBlankEnrichment(client, effectiveItem, changes, cataloguePreview, legacyOnly);
      return saveError ? json({ error: 'Item details could not be saved. Try again.' }, 503) : json(saved);
    }
    const limited = await enforceRateLimit(client, 'details-search');
    if (limited) return limited;
    return json({ candidates: (await providerCandidates(effectiveItem, true)).map((candidate) => ({ ...candidate, details: blankOnly(effectiveItem, candidate) })).filter((candidate) => Object.keys(candidate.details).length).slice(0, 8) });
  } catch (error) { return json({ error: error instanceof Error ? error.message : 'Detail enrichment failed.' }, 500); }
});
