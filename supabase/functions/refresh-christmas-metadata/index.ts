// Reuse the TMDB_API_KEY already used by the Film & TV enrichment functions.
// This worker neither inserts nor changes media records.
import { createClient } from 'https://esm.sh/@supabase/supabase-js@2';
import { processChristmasMetadataBatch } from '../_shared/refresh-christmas-metadata-core.js';
import { resolveCanonicalSyncMode } from '../_shared/refresh-shelf-matches-core.js';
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

type Classified = { kind: 'film' | 'television'; row: Classification };

async function classify(candidate: Candidate, apiKey: string, checkedAt: string): Promise<Classified> {
  const type: TmdbType = candidate.kind === 'film' ? 'movie' : 'tv';
  const id = candidate.tmdb_id
    ? Number(candidate.tmdb_id)
    : await resolveTmdbId({ type, title: candidate.title, year: candidate.year! }, apiKey);
  const payload = id && id <= 2147483647
    ? await loadTmdbJson<{ keywords?: Keyword[]; results?: Keyword[] }>(type + '/' + id + '/keywords', apiKey)
    : null;
  const keywords = payload?.keywords ?? payload?.results ?? [];
  return {
    kind: candidate.kind,
    row: {
      work_key: candidate.work_key, tmdb_id: id && id <= 2147483647 ? String(id) : null,
      christmas_match: keywords.some(({ id }) => christmasKeywords.has(id)),
      checked_at: checkedAt,
    },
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
  if (!batch.length) return reply({ checked: 0, failed: 0, seasonalSynced: 0, more: false, interrupted: false });

  const apiKey = Deno.env.get('TMDB_API_KEY');
  const serviceKey = Deno.env.get('SUPABASE_SERVICE_ROLE_KEY');
  if (!apiKey || !serviceKey) return reply({ error: 'Christmas catalogue enrichment is unavailable.' }, 503);

  const checkedAt = new Date().toISOString();
  const service = createClient(url, serviceKey);

  const { data: flagRows, error: flagError } = await service
    .from('home_feature_flags')
    .select('id')
    .in('id', ['canonical_titles', 'canonical_identity']);
  const syncMode = resolveCanonicalSyncMode(flagRows, flagError);

  const outcome = await processChristmasMetadataBatch({
    batch,
    checkedAt,
    allowLegacyOnly: syncMode.allowLegacyOnly,
    classifyCandidate: (item: Candidate, ts: string) => classify(item, apiKey, ts),
    syncSeasonalTitle: (params: Record<string, unknown>) => service.rpc('sync_seasonal_title_metadata', params),
    saveLegacyRow: (row: Record<string, unknown>) => service.from('seasonal_media_metadata').upsert([row]),
  });

  if (outcome.failedWorkKeys.length > 0) {
    console.warn('refresh-christmas-metadata partial failure:', { stage: outcome.failureStage, failed: outcome.failed });
  }

  return reply({
    checked: outcome.checked,
    failed: outcome.failed,
    seasonalSynced: outcome.seasonalSynced,
    more: outcome.more,
    interrupted: outcome.interrupted,
    failureStage: outcome.failureStage,
    error: outcome.error,
  });
});
