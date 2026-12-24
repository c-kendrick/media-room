const FAILURE_MESSAGES = {
  tmdb_unavailable: 'TMDB is temporarily unavailable.',
  seasonal_sync_failed: 'Canonical seasonal metadata could not be synced for some entries.',
  legacy_save_failed: 'Some Christmas metadata matches could not be saved.',
};

export async function processChristmasMetadataBatch({
  batch,
  checkedAt,
  classifyCandidate,
  syncSeasonalTitle,
  saveLegacyRow,
  allowLegacyOnly = false,
  chunkSize = 4,
}) {
  const classified = [];
  let classificationFailed = false;
  for (let start = 0; start < batch.length; start += chunkSize) {
    const results = await Promise.allSettled(
      batch.slice(start, start + chunkSize).map((item) => classifyCandidate(item, checkedAt)),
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
  let seasonalSynced = 0;
  let legacyCompatibility = false;
  const failures = [];
  const completedKeys = [];

  for (const { kind, row } of classified) {
    if (row.tmdb_id) {
      const { error: syncError } = await syncSeasonalTitle({
        target_work_key: `${kind}:tmdb:${row.tmdb_id}`,
        target_tmdb_id: row.tmdb_id,
        is_christmas: row.christmas_match,
        metadata: null,
        checked_ts: row.checked_at,
      });
      if (syncError) {
        if (allowLegacyOnly && syncError.code === 'PGRST202') {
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
    seasonalSynced,
    legacyCompatibility,
    more: batch.length === 16 || failed > 0,
    interrupted: failed > 0,
    failureStage,
    error: failureStage ? FAILURE_MESSAGES[failureStage] : null,
    completedKeys,
    failedWorkKeys: failures.map((entry) => entry.workKey),
  };
}
