import type { SupabaseClient } from 'https://esm.sh/@supabase/supabase-js@2';

type Entry = { id: string };
type Changes = Record<string, unknown>;

export async function loadEnrichmentItems<T extends Entry>(client: SupabaseClient, entries: T[], cataloguePreview: boolean) {
  if (!entries.length) return { items: entries, legacyOnly: false };
  const { data, error } = await client.rpc('load_effective_media_items', {
    target_media_item_ids: entries.map(({ id }) => id),
    catalogue_preview: cataloguePreview,
  });
  if (error?.code === 'PGRST202') return { items: entries, legacyOnly: true };
  if (error || !Array.isArray(data)) throw new Error('Current item details could not be loaded. Try again.');
  const byId = new Map(data.map((row: T) => [row.id, row]));
  const items = entries.flatMap((entry) => {
    const effective = byId.get(entry.id);
    return effective ? [{ ...entry, ...effective }] : [];
  });
  return { items, legacyOnly: false };
}

export async function saveBlankEnrichment<T extends Entry>(
  client: SupabaseClient, item: T, changes: Changes, cataloguePreview: boolean, legacyOnly: boolean,
) {
  if (!legacyOnly) {
    const { data, error } = await client.rpc('save_enrichment_if_blank', {
      target_media_item_id: item.id, changes, catalogue_preview: cataloguePreview,
    });
    return {
      error,
      applied: data?.applied || {},
      affected_item_ids: data?.affected_item_ids || [],
      affected_library_ids: data?.affected_library_ids || [],
    };
  }

  let update = client.from('media_items').update(changes).eq('id', item.id).is('deleted_at', null);
  const saved = item as T & Changes;
  for (const field of Object.keys(changes)) {
    const prior = saved[field];
    update = prior == null
      ? update.is(field, null)
      : update.eq(field, Array.isArray(prior) ? '{}' : prior);
  }
  const { data, error } = await update.select('id').maybeSingle();
  return {
    error,
    applied: data ? changes : {},
    affected_item_ids: data ? [item.id] : [],
    affected_library_ids: [],
  };
}
