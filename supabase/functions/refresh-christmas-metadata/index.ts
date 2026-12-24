// Reuse the TMDB_API_KEY already used by the Film & TV enrichment functions.
// This worker neither inserts nor changes media records.
import { createClient } from 'https://esm.sh/@supabase/supabase-js@2';
import { loadTmdbJson, resolveTmdbId, type TmdbType } from '../_shared/tmdb-identity.ts';

const cors = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Headers': 'authorization, apikey, content-type',
  'Access-Control-Allow-Methods': 'POST, OPTIONS',
};
const reply = (body: unknown, status = 200) => Response.json(body, { status, headers: cors });
// Verified against TMDB's daily keyword ID export on 14 December 2026.
const christmasKeywords = new Set([
  207317, // Christmas
  260365, // Christmas Eve
  1991,   // Santa Claus
  1441,   // Christmas party
  255088, // Christmas special
]);

type Candidate = { work_key: string; kind: 'film' | 'television'; tmdb_id: string | null; title: string; year: number | null };
type Keyword = { id: number };
type Classification = { work_key: string; tmdb_id: string | null; christmas_match: boolean; checked_at: string };

async function classify(candidate: Candidate, apiKey: string, checkedAt: string): Promise<Classification> {
  const type: TmdbType = candidate.kind === 'film' ? 'movie' : 'tv';
  const id = candidate.tmdb_id
    ? Number(candidate.tmdb_id)
    : await resolveTmdbId({ type, title: candidate.title, year: candidate.year! }, apiKey);
  const payload = id && id <= 2147483647
    ? await loadTmdbJson<{ keywords?: Keyword[]; results?: Keyword[] }>(type + '/' + id + '/keywords', apiKey)
    : null;
  const keywords = payload?.keywords ?? payload?.results ?? [];
  return {
    work_key: candidate.work_key, tmdb_id: id && id <= 2147483647 ? String(id) : null,
    christmas_match: keywords.some(({ id }) => christmasKeywords.has(id)),
    checked_at: checkedAt,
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

  const url = Deno.env.get('SUPABASE_URL')!;
  const client = createClient(url, Deno.env.get('SUPABASE_ANON_KEY')!, { global: { headers: { Authorization: authorization } } });
  const { data, error } = await client.rpc('christmas_metadata_batch', { target_club_id: body.clubId });
  if (error) return error.code === '42501' || error.code === 'PGRST301'
    ? reply({ error: 'An active administrator in this club is required.' }, 403)
    : reply({ error: 'The catalogue could not be loaded.' }, 503);
  const batch = data as Candidate[];
  if (!batch.length) return reply({ checked: 0, more: false });

  const apiKey = Deno.env.get('TMDB_API_KEY');
  const serviceKey = Deno.env.get('SUPABASE_SERVICE_ROLE_KEY');
  if (!apiKey || !serviceKey) return reply({ error: 'Christmas catalogue enrichment is unavailable.' }, 503);

  const classified: Classification[] = [];
  const checkedAt = new Date().toISOString();
  for (let start = 0; start < batch.length; start += 4) {
    const checked = await Promise.allSettled(batch.slice(start, start + 4).map((item) => classify(item, apiKey, checkedAt)));
    for (const result of checked) if (result.status === 'fulfilled') classified.push(result.value);
    if (checked.some((result) => result.status === 'rejected')) break;
  }
  if (classified.length) {
    const service = createClient(url, serviceKey);
    const { error: saveError } = await service.from('seasonal_media_metadata').upsert(classified);
    if (saveError) return reply({ error: 'Christmas matches could not be saved.' }, 503);
    for (const row of classified) {
      if (!row.tmdb_id) continue;
      const { error: syncError } = await service.rpc('sync_seasonal_title_metadata', {
        target_work_key: row.work_key,
        target_tmdb_id: row.tmdb_id,
        is_christmas: row.christmas_match,
        metadata: null,
        checked_ts: row.checked_at,
      });
      if (syncError && syncError.code !== 'PGRST202') {
        console.warn('sync_seasonal_title_metadata skipped:', syncError.message);
      }
    }
  }
  return reply({ checked: classified.length, more: batch.length === 16, interrupted: classified.length < batch.length });
});
