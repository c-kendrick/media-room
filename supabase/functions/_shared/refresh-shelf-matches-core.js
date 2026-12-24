const FAILURE_MESSAGES = {
  tmdb_unavailable: 'TMDB is temporarily unavailable.',
  canonical_defaults_missing: 'Canonical catalogue registration failed for some entries.',
  ensure_canonical_failed: 'Canonical catalogue registration failed for some entries.',
  relink_failed: 'Some provisional items could not be relinked.',
  seasonal_sync_failed: 'Canonical seasonal metadata could not be synced for some entries.',
  legacy_save_failed: 'Some shelf matches could not be saved.',
};

const CANONICAL_FLAG_IDS = new Set(['canonical_titles', 'canonical_identity']);

/**
 * Determine whether a database is explicitly pre-canonical (legacy-only) based
 * on `public.home_feature_flags`. Fails closed (canonical required) when flags
 * cannot be read or when either canonical rollout flag is installed.
 */
export function resolveCanonicalSyncMode(flagRows, flagError = null) {
  if (flagError || !Array.isArray(flagRows)) {
    return { allowLegacyOnly: false, canonicalInstalled: true, reason: 'flags_unavailable' };
  }
  const canonicalInstalled = flagRows.some((row) => CANONICAL_FLAG_IDS.has(row?.id));
  return {
    allowLegacyOnly: !canonicalInstalled,
    canonicalInstalled,
    reason: canonicalInstalled ? 'canonical_installed' : 'legacy_only',
  };
}

export async function processShelfMatchBatch({
  batch,
  clubId,
  actorId,
  checkedAt,
  startedAt,
  classifyCandidate,
  saveLegacyRow,
  ensureCanonicalTitle,
  relinkProvisionalItems,
  syncSeasonalTitle,
  allowLegacyOnly = false,
  chunkSize = 4,
}) {
  const classified = [];
  let classificationFailed = false;
  for (let index = 0; index < batch.length; index += chunkSize) {
    const results = await Promise.allSettled(
      batch.slice(index, index + chunkSize).map((item) => classifyCandidate(item, checkedAt)),
    );
    for (const result of results) {
      if (result.status === 'fulfilled') classified.push(result.value);
    }
    if (results.some((result) => result.status === 'rejected')) {
      classificationFailed = true;
      break;
    }
  }

  let checked = 0;
  let registered = 0;
  let relinked = 0;
  let seasonalSynced = 0;
  let legacyCompatibility = false;
  const failures = [];
  const completedKeys = [];

  for (const { kind, row, canonicalDefaults } of classified) {
    let titleId = null;
    let rowLegacyFallback = false;

    if (row.tmdb_id) {
      const endpoint = kind === 'film' ? 'movie' : 'tv';
      const sourceRef = `tmdb:${endpoint}:${row.tmdb_id}`;

      if (!canonicalDefaults) {
        failures.push({ workKey: row.work_key, stage: 'canonical_defaults_missing' });
        continue;
      }

      const { data: ensured, error: ensureError } = await ensureCanonicalTitle({
        kind,
        provider_name: 'tmdb',
        provider_work_id: row.tmdb_id,
        canonical_defaults: canonicalDefaults,
        source_reference: sourceRef,
      });

      if (ensureError) {
        if (allowLegacyOnly && ensureError.code === 'PGRST202') {
          rowLegacyFallback = true;
          legacyCompatibility = true;
        } else {
          failures.push({
            workKey: row.work_key,
            stage: 'ensure_canonical_failed',
            code: ensureError.code ?? null,
            message: ensureError.message,
          });
          continue;
        }
      } else if (typeof ensured?.title_id === 'string' && ensured.title_id) {
        titleId = ensured.title_id;
        if (ensured.created) registered += 1;
      } else {
        failures.push({ workKey: row.work_key, stage: 'ensure_canonical_failed' });
        continue;
      }

      if (titleId) {
        // Once canonical registration succeeded, relink is strictly required
        // (never mask PGRST202 / missing signature drift as compatibility success).
        const { data: relinkData, error: relinkError } = await relinkProvisionalItems({
          target_club_id: clubId,
          acting_user_id: actorId,
          kind,
          provider_name: 'tmdb',
          provider_work_id: row.tmdb_id,
          target_title_id: titleId,
          target_work_key: row.work_key,
          evidence_reference: sourceRef,
        });
        if (relinkError) {
          failures.push({
            workKey: row.work_key,
            stage: 'relink_failed',
            code: relinkError.code ?? null,
            message: relinkError.message,
          });
          continue;
        }
        relinked += Number(relinkData?.relinked_items || 0);
      }

      const seasonalWorkKey = titleId ? `canonical:${titleId}` : `${kind}:tmdb:${row.tmdb_id}`;
      const { error: syncError } = await syncSeasonalTitle({
        target_work_key: seasonalWorkKey,
        target_tmdb_id: row.tmdb_id,
        is_christmas: row.christmas_match,
        metadata: row.shelf_metadata ?? null,
        checked_ts: row.shelf_checked_at ?? row.checked_at,
      });
      if (syncError) {
        if (rowLegacyFallback && allowLegacyOnly && syncError.code === 'PGRST202') {
          legacyCompatibility = true;
        } else {
          failures.push({
            workKey: row.work_key,
            stage: 'seasonal_sync_failed',
            code: syncError.code ?? null,
            message: syncError.message,
          });
          continue;
        }
      } else {
        seasonalSynced += 1;
      }
    }

    const { error: saveError } = await saveLegacyRow(row);
    if (saveError) {
      failures.push({
        workKey: row.work_key,
        stage: 'legacy_save_failed',
        code: saveError.code ?? null,
        message: saveError.message,
      });
      continue;
    }

    checked += 1;
    completedKeys.push(row.work_key);
  }

  const unclassifiedCount = batch.length - classified.length;
  const failed = unclassifiedCount + failures.length;
  const failureStage = failures.length > 0
    ? failures[0].stage
    : (classificationFailed || unclassifiedCount > 0 ? 'tmdb_unavailable' : null);

  return {
    checked,
    failed,
    registered,
    relinked,
    seasonalSynced,
    legacyCompatibility,
    more: batch.length === 16 || failed > 0,
    interrupted: failed > 0,
    failureStage,
    error: failureStage ? FAILURE_MESSAGES[failureStage] : null,
    completedKeys,
    failedWorkKeys: failures.map((entry) => entry.workKey),
    startedAt,
    // On any failure, restart pagination at null on resume so completed rows
    // (already stamped with shelf_checked_at >= startedAt) are skipped and failed
    // rows are retried without skipping ahead.
    afterKey: failed === 0 ? (batch.at(-1)?.work_key ?? null) : null,
  };
}
