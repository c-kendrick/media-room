import { createClient } from 'https://esm.sh/@supabase/supabase-js@2';
import { loadTmdbJson, resolveTmdbId, type TmdbType } from '../_shared/tmdb-identity.ts';
import { tmdbShelfClassification, tmdbShelfResponse, type TmdbShelfDetails } from '../_shared/tmdb-shelf-metadata.ts';

const cors = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Headers': 'authorization, apikey, content-type',
  'Access-Control-Allow-Methods': 'POST, OPTIONS',
};
const reply = (body: unknown, status = 200) => Response.json(body, { status, headers: cors });
type Candidate = { work_key: string; kind: 'film' | 'television'; tmdb_id: string | null; title: string; year: number | null };

async function classify(candidate: Candidate, apiKey: string, checkedAt: string) {
  const type: TmdbType = candidate.kind === 'film' ? 'movie' : 'tv';
  const id = candidate.tmdb_id ? Number(candidate.tmdb_id) : candidate.year
    ? await resolveTmdbId({ type, title: candidate.title, year: candidate.year }, apiKey) : undefined;
  const validId = id && id <= 2147483647 ? id : null;
  const details = validId ? await loadTmdbJson<TmdbShelfDetails>(type + '/' + validId, apiKey, {
    append_to_response: tmdbShelfResponse(type),
  }) : null;
  return { work_key: candidate.work_key, tmdb_id: validId ? String(validId) : null, ...tmdbShelfClassification(details, checkedAt) };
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
    const { error: saveError } = await service.from('seasonal_media_metadata').upsert(classified, { defaultToNull: false });
    if (saveError) return reply({ error: 'Shelf matches could not be saved.' }, 503);
    for (const row of classified) {
      if (!row.tmdb_id) continue;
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
