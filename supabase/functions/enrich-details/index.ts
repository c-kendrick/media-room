// Deploy with: supabase functions deploy enrich-details
// Protected secrets: TMDB_API_KEY, RAWG_API_KEY; GOOGLE_BOOKS_API_KEY is optional.
import { createClient, type SupabaseClient } from 'https://esm.sh/@supabase/supabase-js@2';
import { enrichmentDraft } from '../_shared/enrichment-draft.ts';
import { getTmdbTitle, isTmdbItemId, searchTmdbTitles, tmdbItemFields } from '../_shared/tmdb-title-search.ts';
import { tmdbShelfClassification } from '../_shared/tmdb-shelf-metadata.ts';

const cors = { 'Access-Control-Allow-Origin': '*', 'Access-Control-Allow-Headers': 'authorization, apikey, content-type' };
const json = (value: unknown, status = 200, headers: Record<string, string> = {}) => new Response(JSON.stringify(value), { status, headers: { ...cors, 'Content-Type': 'application/json', ...headers } });
const normalized = (value: unknown) => String(value || '').trim().toLocaleLowerCase().replace(/[^a-z0-9]+/g, ' ').trim();
const yearFrom = (value: unknown) => Number(String(value || '').slice(0, 4)) || null;

type MediaType = 'film' | 'television' | 'book' | 'game';
type Details = { year?: number | null; creator?: string | null; director?: string | null; description?: string | null; format?: string | null; platforms?: string[]; genres?: string[]; runtime?: number | null };
type MediaItem = Details & { id: string; collection_id: string; type: MediaType; title: string; contributor_id?: string | null; contributed_to_shelf_id?: string | null };
type ProviderItem = Pick<MediaItem, 'type' | 'title' | 'year'>;
type Candidate = { id: string | number; title: string; year: number | null; provider: string; details: Details; year_fallback?: boolean };
type TmdbEndpoint = 'movie' | 'tv';
type TmdbMatch = { id: number; title?: string; name?: string; release_date?: string; first_air_date?: string };
const writableFields = ['year', 'creator', 'director', 'description', 'format', 'platforms', 'genres', 'runtime'] as const;
const isBlank = (value: unknown) => value === null || value === undefined || value === '' || (Array.isArray(value) && value.length === 0);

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
  const response = await fetch(`https://api.themoviedb.org/3/search/${endpoint}?api_key=${encodeURIComponent(key)}&query=${encodeURIComponent(title)}${yearQuery}`);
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
  const endpoints: TmdbEndpoint[] = [preferred, preferred === 'tv' ? 'movie' : 'tv'];
  const matches = (await Promise.all(endpoints.map(async (endpoint) => ({ endpoint, matches: await tmdbEndpointMatches(key, endpoint, item, manualReview) })))).flatMap(({ endpoint, matches: endpointMatches }) => {
    const strictMatches = endpointMatches.filter(({ yearFallback }) => !yearFallback).slice(0, 2);
    const selected = manualReview && item.year
      ? [...strictMatches, ...endpointMatches.filter(({ yearFallback }) => yearFallback).slice(0, 4 - strictMatches.length)]
      : endpointMatches.slice(0, 4);
    return selected.map(({ match, yearFallback }) => ({ endpoint, match, yearFallback }));
  });
  return Promise.all(matches.map(async ({ endpoint, match, yearFallback }) => {
    const response = await fetch(`https://api.themoviedb.org/3/${endpoint}/${match.id}?api_key=${encodeURIComponent(key)}&append_to_response=credits`);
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
  const response = await fetch(`https://www.googleapis.com/books/v1/volumes?q=${encodeURIComponent(`intitle:${item.title}`)}&maxResults=8&printType=books${keyPart}`);
  if (!response.ok) throw new Error('Google Books search failed');
  return ((await response.json()).items || []).map((result: { id: string; volumeInfo?: { title?: string; publishedDate?: string; authors?: string[]; description?: string; categories?: string[]; pageCount?: number } }) => {
    const book = result.volumeInfo || {};
    return { id: result.id, title: book.title || '', year: yearFrom(book.publishedDate), provider: 'Google Books', details: { year: yearFrom(book.publishedDate), creator: book.authors?.join(', ') || null, description: book.description || null, genres: book.categories || [] } };
  });
}

async function rawgCandidates(item: ProviderItem): Promise<Candidate[]> {
  const key = Deno.env.get('RAWG_API_KEY');
  if (!key) throw new Error('RAWG_API_KEY is not configured');
  const search = await fetch(`https://api.rawg.io/api/games?key=${encodeURIComponent(key)}&search=${encodeURIComponent(item.title)}&page_size=8`);
  if (!search.ok) throw new Error('RAWG search failed');
  const matches = (await search.json()).results || [];
  return Promise.all(matches.map(async (match: { id: number; name?: string; released?: string; genres?: { name?: string }[]; platforms?: { platform?: { name?: string } }[] }) => {
    const response = await fetch(`https://api.rawg.io/api/games/${match.id}?key=${encodeURIComponent(key)}`);
    if (!response.ok) throw new Error('RAWG details failed');
    const detail = await response.json();
    const developers = (detail.developers || []).map((entry: { name?: string }) => entry.name).filter(Boolean);
    const publishers = (detail.publishers || []).map((entry: { name?: string }) => entry.name).filter(Boolean);
    return { id: match.id, title: match.name || '', year: yearFrom(match.released), provider: 'RAWG', details: {
      year: yearFrom(match.released), creator: [...developers, ...publishers].join(', ') || null,
      description: detail.description_raw || null, genres: (match.genres || []).map((entry) => entry.name).filter(Boolean),
      platforms: (match.platforms || []).map((entry) => entry.platform?.name).filter(Boolean),
    } };
  }));
}

function providerCandidates(item: ProviderItem, manualReview = false) {
  if (item.type === 'book') return googleBookCandidates(item);
  if (item.type === 'game') return rawgCandidates(item);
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
  const exact = candidates.filter((candidate) => normalized(candidate.title) === normalized(item.title)
    && (!item.year || !candidate.year || candidate.year === item.year)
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

async function overlayEffectiveDetails(client: SupabaseClient, items: MediaItem[], cataloguePreview: boolean): Promise<MediaItem[]> {
  if (!items.length) return items;
  const { data, error } = await client.rpc('load_effective_media_items', {
    target_media_item_ids: items.map((item) => item.id),
    catalogue_preview: cataloguePreview,
  });
  if (error) {
    if (error.code === 'PGRST202') return items;
    console.warn('Could not read effective media details; using raw entry rows.', error.code);
    return items;
  }
  if (!Array.isArray(data)) return items;
  const byId = new Map(data.map((row: MediaItem) => [row.id, row]));
  return items.map((item) => byId.has(item.id) ? { ...item, ...byId.get(item.id) } : item);
}

async function saveEnrichedDetails(client: SupabaseClient, itemId: string, changes: Details, cataloguePreview: boolean) {
  const { data, error } = await client.rpc('save_media_item_details', {
    target_media_item_id: itemId,
    changes,
    catalogue_preview: cataloguePreview,
  });
  if (!error) {
    return {
      error: null,
      affected_item_ids: Array.isArray(data?.affected_item_ids) ? data.affected_item_ids : [itemId],
      affected_library_ids: Array.isArray(data?.affected_library_ids) ? data.affected_library_ids : [],
    };
  }
  if (error.code !== 'PGRST202') return { error, affected_item_ids: [], affected_library_ids: [] };
  const { error: updateError } = await client.from('media_items').update(changes).eq('id', itemId);
  return { error: updateError, affected_item_ids: updateError ? [] : [itemId], affected_library_ids: [] };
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
      return json({ candidates: (await providerCandidates(draft, true)).filter((candidate) => writableFields.some((field) => !isBlank(candidate.details[field]))).slice(0, 8) });
    }
    const isAdmin = profile?.role === 'admin';

    if (body.enrich_section) {
      if (!body.collection_id || !['screen', 'book', 'game'].includes(body.enrich_section)) return json({ error: 'Choose a valid collection section.' }, 400);
      const { data: collection } = await client.from('collections').select('id,owner_id').eq('id', body.collection_id).single();
      if (!collection || (collection.owner_id !== user.id && !isAdmin)) return json({ error: 'Only the collection owner or an administrator can enrich details.' }, 403);
      let itemQuery = client.from('media_items').select('id,collection_id,library_id,type,title,year,creator,director,description,format,platforms,genres,runtime,libraries!inner(deleted_at)').eq('collection_id', collection.id).is('deleted_at', null).is('libraries.deleted_at', null);
      if (body.library_id) itemQuery = itemQuery.eq('library_id', body.library_id);
      const { data: rows, error } = await itemQuery;
      if (error) return json({ error: error.message }, 400);
      const effectiveRows = await overlayEffectiveDetails(client, (rows || []) as MediaItem[], cataloguePreview);
      const types = body.enrich_section === 'screen' ? ['film', 'television'] : [body.enrich_section];
      const targets = effectiveRows.filter((item: MediaItem) => types.includes(item.type) && writableFields.some((field) => isBlank(item[field]))).slice(0, 50);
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
          const { error: updateError } = await saveEnrichedDetails(client, item.id, changes, cataloguePreview);
          if (!updateError) enriched += 1;
        }
      }
      return json({ enriched, reviewed: targets.length, unmatched: targets.length - enriched, warnings: [...warnings] });
    }

    const { data: item, error } = await client.from('media_items').select('id,collection_id,type,title,year,creator,director,description,format,platforms,genres,runtime,contributor_id,contributed_to_shelf_id,libraries!inner(deleted_at)').is('libraries.deleted_at', null).is('deleted_at', null).eq('id', body.media_item_id).single();
    if (error || !item) return json({ error: 'Media item was not found.' }, 404);
    if (!await canEnrichMediaItem(client, item, user.id, isAdmin)) return json({ error: 'Only the collection owner, an administrator, or the active collaborator who added this item can enrich its details.' }, 403);
    const [effectiveItem] = await overlayEffectiveDetails(client, [item as MediaItem], cataloguePreview);
    if (body.candidate) {
      const applied = blankOnly(effectiveItem, body.candidate);
      let affected_item_ids = [effectiveItem.id];
      let affected_library_ids: string[] = [];
      if (Object.keys(applied).length) {
        const saved = await saveEnrichedDetails(client, effectiveItem.id, applied, cataloguePreview);
        if (saved.error) return json({ error: saved.error.message }, 400);
        affected_item_ids = saved.affected_item_ids;
        affected_library_ids = saved.affected_library_ids;
      }
      return json({ applied, affected_item_ids, affected_library_ids });
    }
    const limited = await enforceRateLimit(client, 'details-search');
    if (limited) return limited;
    return json({ candidates: (await providerCandidates(effectiveItem, true)).map((candidate) => ({ ...candidate, details: blankOnly(effectiveItem, candidate) })).filter((candidate) => Object.keys(candidate.details).length).slice(0, 8) });
  } catch (error) { return json({ error: error instanceof Error ? error.message : 'Detail enrichment failed.' }, 500); }
});
