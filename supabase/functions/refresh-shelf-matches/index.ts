import { createClient } from 'https://esm.sh/@supabase/supabase-js@2';
import { processShelfMatchBatch, resolveCanonicalSyncMode } from '../_shared/refresh-shelf-matches-core.js';
import { loadTmdbJson, resolveTmdbId, type TmdbType } from '../_shared/tmdb-identity.ts';
import { tmdbShelfClassification, tmdbShelfResponse } from '../_shared/tmdb-shelf-metadata.ts';
import { isTmdbItemId, tmdbItemFields, type TmdbItemDetails } from '../_shared/tmdb-title-search.ts';

const cors = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Headers': 'authorization, apikey, content-type',
  'Access-Control-Allow-Methods': 'POST, OPTIONS',
};
const reply = (body: unknown, status = 200) => Response.json(body, { status, headers: cors });
type Candidate = { work_key: string; kind: 'film' | 'television'; tmdb_id: string | null; title: string; year: number | null };

function buildCanonicalDefaults(details: TmdbItemDetails | null, type: TmdbType): Record<string, unknown> | null {
  if (!details) return null;
  const movie = type === 'movie';
  const title = (movie ? details.title : details.name)?.trim();
  if (!title) return null;
  const rawYear = Number((movie ? details.release_date : details.first_air_date)?.slice(0, 4));
  const year = Number.isInteger(rawYear) && rawYear >= 1000 && rawYear <= 9999 ? rawYear : null;
  const fields = tmdbItemFields(details, type, year);
  const runtime = typeof fields.runtime === 'number' && Number.isInteger(fields.runtime) && fields.runtime > 0 ? fields.runtime : null;
  const original = (movie ? details.original_title : details.original_name)?.trim();
  const posterUrl = details.poster_path ? 'https://image.tmdb.org/t/p/w780' + details.poster_path : null;
  const canonicalDefaults: Record<string, unknown> = {
    title,
    year,
    director: fields.director || null,
    creator: fields.creator || null,
    description: fields.description || null,
    poster_url: posterUrl,
    genres: Array.isArray(fields.genres) ? fields.genres.filter((genre) => typeof genre === 'string') : [],
    runtime,
  };
  if (original && original !== title) canonicalDefaults.alternate_titles = [original];
  return canonicalDefaults;
}

async function classify(
  candidate: Candidate, apiKey: string, checkedAt: string,
  detailRequests: Map<string, Promise<TmdbItemDetails | null>>,
) {
  const type: TmdbType = candidate.kind === 'film' ? 'movie' : 'tv';
  const id = candidate.tmdb_id ? Number(candidate.tmdb_id) : candidate.year
    ? await resolveTmdbId({ type, title: candidate.title, year: candidate.year }, apiKey) : undefined;
  let details = null;
  const validId = isTmdbItemId(id) ? id : null;
  if (validId) {
    const path = type + '/' + validId;
    if (!detailRequests.has(path)) {
      detailRequests.set(path, loadTmdbJson<TmdbItemDetails>(path, apiKey, {
        append_to_response: 'credits,' + tmdbShelfResponse(type),
      }));
    }
    details = await detailRequests.get(path)!;
  }
  // The provider helper returns null only on a confirmed 404. Discard the stale
  // cache ID and checkpoint the observed miss without claiming a canonical link.
  const staleTmdbId = validId !== null && details === null;
  return {
    kind: candidate.kind,
    row: { work_key: candidate.work_key, tmdb_id: validId && !staleTmdbId ? String(validId) : null, ...tmdbShelfClassification(details, checkedAt) },
    canonicalDefaults: validId ? buildCanonicalDefaults(details, type) : null,
    staleTmdbId,
  };
}

Deno.serve(async (request) => {
  if (request.method === 'OPTIONS') return new Response(null, { status: 204, headers: cors });
  if (request.method !== 'POST') return reply({ error: 'Method not allowed.' }, 405);
  const authorization = request.headers.get('Authorization');
  if (!authorization?.startsWith('Bearer ')) return reply({ error: 'Sign in is required.' }, 401);
  const body = await request.json().catch(() => null);
  if (typeof body?.clubId !== 'string' || !/^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/i.test(body.clubId)) {
    return reply({ error: 'Select a club first.' }, 400);
  }
  const now = Date.now();
  const start = body.startedAt == null ? now : Date.parse(body.startedAt);
  if (!Number.isFinite(start) || start > now + 5_000 || (body.afterKey != null
    && (typeof body.afterKey !== 'string' || body.afterKey.length > 100))) {
    return reply({ error: 'Invalid refresh position.' }, 400);
  }
  const startedAt = new Date(start).toISOString();
  const url = Deno.env.get('SUPABASE_URL')!;
  const client = createClient(url, Deno.env.get('SUPABASE_ANON_KEY')!, { global: { headers: { Authorization: authorization } } });
  const { data: authData, error: authError } = await client.auth.getUser();
  if (authError || !authData?.user?.id) return reply({ error: 'Sign in is required.' }, 401);
  const actorId = authData.user.id;

  const { data, error } = await client.rpc('home_shelf_metadata_batch', {
    target_club_id: body.clubId, after_key: body.afterKey ?? null, started_at: startedAt,
  });
  if (error) return error.code === '42501' || error.code === 'PGRST301'
    ? reply({ error: 'An active administrator in this club is required.' }, 403)
    : reply({ error: 'The catalogue could not be loaded.' }, 503);
  const batch = data as Candidate[];
  if (!batch.length) return reply({ checked: 0, failed: 0, relinked: 0, registered: 0, seasonalSynced: 0, more: false, interrupted: false, startedAt });

  const apiKey = Deno.env.get('TMDB_API_KEY');
  const serviceKey = Deno.env.get('SUPABASE_SERVICE_ROLE_KEY');
  if (!apiKey || !serviceKey) return reply({ error: 'Shelf metadata refresh is unavailable.' }, 503);
  const checkedAt = new Date().toISOString();
  const service = createClient(url, serviceKey);

  const { data: flagRows, error: flagError } = await service
    .from('home_feature_flags')
    .select('id')
    .in('id', ['canonical_titles', 'canonical_identity']);
  const syncMode = resolveCanonicalSyncMode(flagRows, flagError);

  const detailRequests = new Map<string, Promise<TmdbItemDetails | null>>();
  const outcome = await processShelfMatchBatch({
    batch,
    clubId: body.clubId,
    actorId,
    checkedAt,
    startedAt,
    allowLegacyOnly: syncMode.allowLegacyOnly,
    classifyCandidate: (item: Candidate, ts: string) => classify(item, apiKey, ts, detailRequests),
    // Never promote user-supplied fields into canonical defaults; only provider data is registered.
    ensureCanonicalTitle: (params: Record<string, unknown>) => service.rpc('ensure_provider_canonical_title', params),
    relinkProvisionalItems: (params: Record<string, unknown>) => service.rpc('relink_provider_provisional_items', params),
    syncSeasonalTitle: (params: Record<string, unknown>) => service.rpc('sync_seasonal_title_metadata', params),
    saveLegacyRow: (row: Record<string, unknown>) => service.from('seasonal_media_metadata').upsert([row], { defaultToNull: false }),
  });

  if (outcome.failedWorkKeys.length > 0) {
    console.warn('refresh-shelf-matches partial failure:', { stage: outcome.failureStage, failed: outcome.failed });
  }

  return reply({
    checked: outcome.checked,
    failed: outcome.failed,
    registered: outcome.registered,
    relinked: outcome.relinked,
    seasonalSynced: outcome.seasonalSynced,
    staleTmdbIds: outcome.staleTmdbIds,
    more: outcome.more,
    interrupted: outcome.interrupted,
    failureStage: outcome.failureStage,
    error: outcome.error,
    startedAt: outcome.startedAt,
    afterKey: outcome.afterKey,
  });
});
