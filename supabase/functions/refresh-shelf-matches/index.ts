import { createClient } from 'https://esm.sh/@supabase/supabase-js@2';
import { loadTmdbJson, resolveTmdbId, type TmdbType } from '../_shared/tmdb-identity.ts';
import { tmdbShelfClassification, tmdbShelfResponse } from '../_shared/tmdb-shelf-metadata.ts';
import { tmdbItemFields, type TmdbItemDetails } from '../_shared/tmdb-title-search.ts';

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

async function classify(candidate: Candidate, apiKey: string, checkedAt: string) {
  const type: TmdbType = candidate.kind === 'film' ? 'movie' : 'tv';
  const id = candidate.tmdb_id ? Number(candidate.tmdb_id) : candidate.year
    ? await resolveTmdbId({ type, title: candidate.title, year: candidate.year }, apiKey) : undefined;
  const validId = id && id <= 2147483647 ? id : null;
  const details = validId ? await loadTmdbJson<TmdbItemDetails>(type + '/' + validId, apiKey, {
    append_to_response: 'credits,' + tmdbShelfResponse(type),
  }) : null;
  return {
    kind: candidate.kind,
    row: { work_key: candidate.work_key, tmdb_id: validId ? String(validId) : null, ...tmdbShelfClassification(details, checkedAt) },
    canonicalDefaults: validId ? buildCanonicalDefaults(details, type) : null,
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
  if (!Number.isFinite(start) || start > now || (body.afterKey != null
    && (typeof body.afterKey !== 'string' || body.afterKey.length > 100))) {
    return reply({ error: 'Invalid refresh position.' }, 400);
  }
  const startedAt = new Date(start).toISOString();
  const url = Deno.env.get('SUPABASE_URL')!;
  const client = createClient(url, Deno.env.get('SUPABASE_ANON_KEY')!, { global: { headers: { Authorization: authorization } } });
  const { data, error } = await client.rpc('home_shelf_metadata_batch', {
    target_club_id: body.clubId, after_key: body.afterKey ?? null, started_at: startedAt,
  });
  if (error) return error.code === '42501' || error.code === 'PGRST301'
    ? reply({ error: 'An active administrator in this club is required.' }, 403)
    : reply({ error: 'The catalogue could not be loaded.' }, 503);
  const batch = data as Candidate[];
  if (!batch.length) return reply({ checked: 0, more: false, startedAt });

  const apiKey = Deno.env.get('TMDB_API_KEY');
  const serviceKey = Deno.env.get('SUPABASE_SERVICE_ROLE_KEY');
  if (!apiKey || !serviceKey) return reply({ error: 'Shelf metadata refresh is unavailable.' }, 503);
  const checkedAt = new Date().toISOString();
  const classified: Awaited<ReturnType<typeof classify>>[] = [];
  for (let index = 0; index < batch.length; index += 4) {
    const results = await Promise.allSettled(batch.slice(index, index + 4).map((item) => classify(item, apiKey, checkedAt)));
    for (const result of results) if (result.status === 'fulfilled') classified.push(result.value);
    if (results.some((result) => result.status === 'rejected')) break;
  }
  if (classified.length) {
    const service = createClient(url, serviceKey);
    const { error: saveError } = await service.from('seasonal_media_metadata').upsert(
      classified.map((entry) => entry.row),
      { defaultToNull: false },
    );
    if (saveError) return reply({ error: 'Shelf matches could not be saved.' }, 503);
    for (const { kind, row, canonicalDefaults } of classified) {
      if (!row.tmdb_id) continue;
      const endpoint = kind === 'film' ? 'movie' : 'tv';
      const sourceRef = `tmdb:${endpoint}:${row.tmdb_id}`;
      // Never promote user-supplied fields into canonical defaults; only provider data is registered.
      if (canonicalDefaults) {
        const { data: ensured, error: ensureError } = await service.rpc('ensure_provider_canonical_title', {
          kind,
          provider_name: 'tmdb',
          provider_work_id: row.tmdb_id,
          canonical_defaults: canonicalDefaults,
          source_reference: sourceRef,
        });
        if (ensureError && ensureError.code !== 'PGRST202') {
          console.warn('ensure_provider_canonical_title skipped:', ensureError.message);
        }
        const titleId = typeof ensured?.title_id === 'string' ? ensured.title_id : null;
        if (titleId) {
          const { error: relinkError } = await service.rpc('relink_provider_provisional_items', {
            kind,
            provider_name: 'tmdb',
            provider_work_id: row.tmdb_id,
            target_title_id: titleId,
            target_work_key: row.work_key,
            evidence_reference: sourceRef,
          });
          if (relinkError && relinkError.code !== 'PGRST202') {
            console.warn('relink_provider_provisional_items skipped:', relinkError.message);
          }
        }
      }
      const { error: syncError } = await service.rpc('sync_seasonal_title_metadata', {
        target_work_key: row.work_key,
        target_tmdb_id: row.tmdb_id,
        is_christmas: row.christmas_match,
        metadata: row.shelf_metadata ?? null,
        checked_ts: row.shelf_checked_at ?? row.checked_at,
      });
      if (syncError && syncError.code !== 'PGRST202') {
        console.warn('sync_seasonal_title_metadata skipped:', syncError.message);
      }
    }
  }
  return reply({
    checked: classified.length, more: batch.length === 16, interrupted: classified.length < batch.length,
    startedAt, afterKey: batch.at(-1)?.work_key,
  });
});
