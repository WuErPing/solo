import AsyncStorage from "@react-native-async-storage/async-storage";
import { UsageQuotaSnapshotSchema, type UsageQuotaSnapshot } from "@server/generated/protocol-schemas";

const key = (id: string) => "solo:usage-preview:v1:" + id;
const maxAge = 6 * 60 * 60 * 1000;

// Only allow fields declared in the quota schema. Never persist provider
// errors, endpoint configuration, or a previous account's raw response.
export function parseUsagePreview(raw: string | null, now = Date.now()): UsageQuotaSnapshot[] {
  if (!raw || raw.length > 128_000) return [];
  try {
    const result = UsageQuotaSnapshotSchema.array().safeParse(JSON.parse(raw));
    if (!result.success) return [];
    return result.data.filter(({ fetchedAt, quotas }) => {
      const age = now - Date.parse(fetchedAt);
      return age >= 0 && age < maxAge && quotas.every(q => !q.resetAt || Date.parse(q.resetAt) > now);
    });
  } catch { return []; }
}

export async function loadUsagePreview(id: string) {
  try { return parseUsagePreview(await AsyncStorage.getItem(key(id))); }
  catch { return []; }
}

export async function saveUsagePreview(id: string, snapshots: UsageQuotaSnapshot[]) {
  try {
    const valid = parseUsagePreview(JSON.stringify(snapshots));
    if (!valid.length) await AsyncStorage.removeItem(key(id));
    else await AsyncStorage.setItem(key(id), JSON.stringify(valid));
  } catch {
    // Storage availability never determines whether a live reading succeeds.
  }
}
