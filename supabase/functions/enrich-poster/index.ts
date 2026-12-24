// Deploy with: supabase functions deploy enrich-poster
// Protected secrets: TMDB_API_KEY, GOOGLE_BOOKS_API_KEY, STEAMGRIDDB_API_KEY
import { createClient, type SupabaseClient } from 'https://esm.sh/@supabase/supabase-js@2';
import { enrichmentDraft } from '../_shared/enrichment-draft.ts';

const cors = { 'Access-Control-Allow-Origin': '*', 'Access-Control-Allow-Headers': 'authorization, apikey, content-type' };
const json = (value: unknown, status = 200, headers: Record<string, string> = {}) => new Response(JSON.stringify(value), { status, headers: { ...cors, 'Content-Type': 'application/json', ...headers } });
const normalized = (value: unknown) => String(value || '').trim().toLocaleLowerCase().replace(/[^a-z0-9]+/g, ' ').trim();
const yearFrom = (value: unknown) => Number(String(value || '').slice(0, 4)) || null;

type MediaItem = { id: string; collection_id: string; type: 'film' | 'television' | 'book' | 'game'; title: string; year: number | null; poster_url?: string | null; contributor_id?: string | null; contributed_to_shelf_id?: string | null };
type ProviderItem = Pick<MediaItem, 'type' | 'title' | 'year'>;
type Candidate = { id: string | number; title: string; year: number | null; poster_url: string; provider: string; year_fallback?: boolean };
type TmdbEndpoint = 'movie' | 'tv';
type TmdbMatch = { id: number; title?: string; name?: string; poster_path?: string; release_date?: string; first_air_date?: string };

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

async function tmdbCandidates(item: ProviderItem, query?: string): Promise<Candidate[]> {
  const key = Deno.env.get('TMDB_API_KEY');
  if (!key) throw new Error('TMDB_API_KEY is not configured');
  const title = query || item.title;
  const preferred: TmdbEndpoint = item.type === 'television' ? 'tv' : 'movie';
  const endpoints: TmdbEndpoint[] = [preferred, preferred === 'tv' ? 'movie' : 'tv'];
  const endpointResults = await Promise.all(endpoints.map(async (endpoint) => {
    const strict = await tmdbSearch(key, endpoint, title, item.year);
    if (strict.length || !item.year) return { endpoint, results: strict, yearFallback: false };
    return { endpoint, results: await tmdbSearch(key, endpoint, title), yearFallback: true };
  }));
  return endpointResults.flatMap(({ endpoint, results, yearFallback }) => results.filter((result) => result.poster_path).slice(0, 4).map((result) => ({
    id: `${endpoint}:${result.id}`, title: result.title || result.name || '', year: yearFrom(result.release_date || result.first_air_date),
    poster_url: `https://image.tmdb.org/t/p/w780${result.poster_path!}`, provider: endpoint === 'movie' ? 'tmdb-film' : 'tmdb-television', year_fallback: yearFallback,
  })));
}

async function googleBookCandidates(item: ProviderItem, query?: string): Promise<Candidate[]> {
  const key = Deno.env.get('GOOGLE_BOOKS_API_KEY');
  if (!key) return [];
  const response = await fetch(`https://www.googleapis.com/books/v1/volumes?q=${encodeURIComponent(`intitle:${query || item.title}`)}&maxResults=20&printType=books&key=${encodeURIComponent(key)}`);
  if (!response.ok) throw new Error('Google Books search failed');
  return ((await response.json()).items || []).flatMap((result: { id: string; volumeInfo?: { title?: string; publishedDate?: string; imageLinks?: { thumbnail?: string } } }) => {
    const cover = result.volumeInfo?.imageLinks?.thumbnail;
    return cover ? [{ id: result.id, title: result.volumeInfo?.title || '', year: yearFrom(result.volumeInfo?.publishedDate), poster_url: cover.replace(/^http:/, 'https:'), provider: 'google-books' }] : [];
  });
}

async function openLibraryCandidates(item: ProviderItem, query?: string): Promise<Candidate[]> {
  const response = await fetch(`https://openlibrary.org/search.json?title=${encodeURIComponent(query || item.title)}&limit=20&fields=key,title,first_publish_year,cover_i`, {
    headers: { 'User-Agent': "Kit's Media Room/1.0 (https://github.com/c-kendrick/media-room)" },
  });
  if (!response.ok) throw new Error('Open Library search failed');
  return ((await response.json()).docs || []).flatMap((result: { key?: string; title?: string; first_publish_year?: number; cover_i?: number }) => result.cover_i ? [{
    id: result.key || result.cover_i, title: result.title || '', year: result.first_publish_year || null,
    poster_url: `https://covers.openlibrary.org/b/id/${result.cover_i}-L.jpg`, provider: 'open-library',
  }] : []);
}

async function bookCandidates(item: ProviderItem, query?: string): Promise<Candidate[]> {
  const google = await googleBookCandidates(item, query);
  if (google.length) return google;
  return openLibraryCandidates(item, query);
}

async function steamGridCandidates(item: ProviderItem, query?: string): Promise<Candidate[]> {
  const key = Deno.env.get('STEAMGRIDDB_API_KEY');
  if (!key) throw new Error('STEAMGRIDDB_API_KEY is not configured');
  const headers = { Authorization: `Bearer ${key}` };
  const search = await fetch(`https://www.steamgriddb.com/api/v2/search/autocomplete/${encodeURIComponent(query || item.title)}`, { headers });
  if (!search.ok) throw new Error('SteamGridDB search failed');
  const games = ((await search.json()).data || []).filter((game: { name?: string }) => normalized(game.name) === normalized(query || item.title));
  if (games.length !== 1) return [];
  const grids = await fetch(`https://www.steamgriddb.com/api/v2/grids/game/${games[0].id}?dimensions=600x900,342x482,660x930&types=static&nsfw=false&humor=false&epilepsy=false`, { headers });
  if (!grids.ok) throw new Error('SteamGridDB artwork search failed');
  return ((await grids.json()).data || []).sort((a: { score?: number }, b: { score?: number }) => (b.score || 0) - (a.score || 0)).slice(0, 8).map((grid: { id: number; url: string }) => ({
    id: grid.id, title: games[0].name, year: null, poster_url: grid.url, provider: 'steamgriddb',
  }));
}

function providerCandidates(item: ProviderItem, query?: string) {
  if (item.type === 'book') return bookCandidates(item, query);
  if (item.type === 'game') return steamGridCandidates(item, query);
  return tmdbCandidates(item, query);
}

async function confidentPoster(item: MediaItem) {
  const candidates = await providerCandidates(item);
  if (item.type === 'game') return candidates[0] || null;
  const exact = candidates.filter((candidate) => normalized(candidate.title) === normalized(item.title)
    && (!item.year || candidate.year === null || candidate.year === item.year)
    && !(candidate.year_fallback && item.year && candidate.year !== item.year));
  const uniqueUrls = [...new Map(exact.map((candidate) => [candidate.poster_url, candidate])).values()];
  return uniqueUrls.length === 1 ? uniqueUrls[0] : null;
}

async function overlayEffectivePosters(client: SupabaseClient, items: MediaItem[], cataloguePreview: boolean): Promise<MediaItem[]> {
  if (!items.length) return items;
  const { data, error } = await client.rpc('load_effective_media_items', {
    target_media_item_ids: items.map((item) => item.id),
    catalogue_preview: cataloguePreview,
  });
  if (error) {
    if (error.code === 'PGRST202') return items;
    console.warn('Could not read effective poster metadata; using raw entry rows.', error.code);
    return items;
  }
  if (!Array.isArray(data)) return items;
  const byId = new Map(data.map((row: MediaItem) => [row.id, row]));
  return items.map((item) => byId.has(item.id) ? { ...item, ...byId.get(item.id) } : item);
}

async function saveEnrichedPoster(client: SupabaseClient, itemId: string, posterUrl: string, cataloguePreview: boolean, onlyIfBlank = false) {
  if (onlyIfBlank) {
    const [effective] = await overlayEffectivePosters(client, [{ id: itemId } as MediaItem], cataloguePreview);
    if (effective?.poster_url) return { error: null, updated: false, affected_item_ids: [], affected_library_ids: [] };
  }
  const { data, error } = await client.rpc('save_media_item_details', {
    target_media_item_id: itemId,
    changes: { poster_url: posterUrl },
    catalogue_preview: cataloguePreview,
  });
  if (!error) {
    return {
      error: null,
      updated: true,
      affected_item_ids: Array.isArray(data?.affected_item_ids) ? data.affected_item_ids : [itemId],
      affected_library_ids: Array.isArray(data?.affected_library_ids) ? data.affected_library_ids : [],
    };
  }
  if (error.code !== 'PGRST202') return { error, updated: false, affected_item_ids: [], affected_library_ids: [] };
  if (onlyIfBlank) {
    const { data: updated, error: updateError } = await client.from('media_items').update({ poster_url: posterUrl }).eq('id', itemId).or('poster_url.is.null,poster_url.eq.').select('id');
    return { error: updateError, updated: Boolean(!updateError && updated?.length), affected_item_ids: updated?.length ? [itemId] : [], affected_library_ids: [] };
  }
  const { error: updateError } = await client.from('media_items').update({ poster_url: posterUrl }).eq('id', itemId);
  return { error: updateError, updated: !updateError, affected_item_ids: updateError ? [] : [itemId], affected_library_ids: [] };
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
    if (body.draft !== undefined) {
      const draft = enrichmentDraft(body.draft);
      if (!draft) return json({ error: 'Enter a valid title, media type, and optional year.' }, 400);
      const limited = await enforceRateLimit(client, 'poster-search');
      if (limited) return limited;
      return json({ candidates: (await providerCandidates(draft)).slice(0, 8) });
    }
    const isAdmin = profile?.role === 'admin';

    if (body.enrich_section) {
      if (!body.collection_id || !['screen', 'book', 'game'].includes(body.enrich_section)) return json({ error: 'Choose a valid collection section.' }, 400);
      const { data: collection } = await client.from('collections').select('id,owner_id').eq('id', body.collection_id).single();
      if (!collection || (collection.owner_id !== user.id && !isAdmin)) return json({ error: 'Only the collection owner or an administrator can enrich posters.' }, 403);
      let itemQuery = client.from('media_items').select('id,collection_id,library_id,type,title,year,poster_url,libraries!inner(deleted_at)').eq('collection_id', collection.id).is('deleted_at', null).is('libraries.deleted_at', null);
      if (body.library_id) itemQuery = itemQuery.eq('library_id', body.library_id);
      const { data: collectionItems, error: itemsError } = await itemQuery;
      if (itemsError) return json({ error: itemsError.message }, 400);
      const sectionTypes = body.enrich_section === 'screen' ? ['film', 'television'] : [body.enrich_section];
      const effectiveItems = await overlayEffectivePosters(client, (collectionItems || []) as MediaItem[], cataloguePreview);
      const targets = effectiveItems.filter((item: MediaItem) => !item.poster_url && sectionTypes.includes(item.type)).slice(0, 50);
      if (targets.length) {
        const limited = await enforceRateLimit(client, 'poster-batch');
        if (limited) return limited;
      }
      const warnings = new Set<string>();
      if (targets.some((item: MediaItem) => ['film', 'television'].includes(item.type)) && !Deno.env.get('TMDB_API_KEY')) warnings.add('TMDB key missing');
      if (targets.some((item: MediaItem) => item.type === 'game') && !Deno.env.get('STEAMGRIDDB_API_KEY')) warnings.add('SteamGridDB key missing');
      let enriched = 0;
      for (let index = 0; index < targets.length; index += 5) {
        const matches = await Promise.all(targets.slice(index, index + 5).map(async (item: MediaItem) => {
          try { return { item, candidate: await confidentPoster(item) }; }
          catch (error) { warnings.add(error instanceof Error ? error.message : 'Provider search failed'); return { item, candidate: null }; }
        }));
        for (const { item, candidate } of matches) {
          if (!candidate) continue;
          const saved = await saveEnrichedPoster(client, item.id, candidate.poster_url, cataloguePreview, true);
          if (!saved.error && saved.updated) enriched += 1;
        }
      }
      return json({ enriched, reviewed: targets.length, unmatched: targets.length - enriched, warnings: [...warnings] });
    }

    const { media_item_id, query, choose_url } = body;
    const { data: item, error } = await client.from('media_items').select('id,collection_id,type,title,year,contributor_id,contributed_to_shelf_id,libraries!inner(deleted_at)').is('libraries.deleted_at', null).is('deleted_at', null).eq('id', media_item_id).single();
    if (error || !item) return json({ error: 'Media item was not found.' }, 404);
    if (!await canEnrichMediaItem(client, item, user.id, isAdmin)) return json({ error: 'Only the collection owner, an administrator, or the active collaborator who added this item can enrich its poster.' }, 403);
    const [effectiveItem] = await overlayEffectivePosters(client, [item as MediaItem], cataloguePreview);
    if (choose_url) {
      const saved = await saveEnrichedPoster(client, effectiveItem.id, choose_url, cataloguePreview, false);
      return saved.error
        ? json({ error: saved.error.message }, 400)
        : json({ poster_url: choose_url, source: 'chosen', affected_item_ids: saved.affected_item_ids, affected_library_ids: saved.affected_library_ids });
    }
    const limited = await enforceRateLimit(client, 'poster-search');
    if (limited) return limited;
    return json({ candidates: (await providerCandidates(effectiveItem, query)).slice(0, 8) });
  } catch (error) { return json({ error: error instanceof Error ? error.message : 'Poster enrichment failed.' }, 500); }
});
