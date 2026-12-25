/** GitHub Release published -> a dated Tally release marker for the matching site. */

const SITE_IDS: Record<string, string> = {
  "whoisjordangarcia/sahgoodgroup": "214fad9a-343c-4abb-9dab-59be137fb826",
  "whoisjordangarcia/personal-website-nextjs":
    "fc443b28-935e-4441-8347-83a4ad6cd7d8",
  "whoisjordangarcia/zahraqayoom": "a554521a-bf95-4fcc-943d-73551e11a163",
  "whoisjordangarcia/trythefit": "ca20cc98-c233-4a4d-b379-a3ef026c3a62",
  "whoisjordangarcia/omniscope": "61707cc5-5e71-4237-a8dc-4b7ecc902c9a",
};

export const TALLY_RELEASES_URL = "https://tally.sahgood.com/api/releases";

export interface ReleaseWebhookPayload {
  action?: string;
  repository?: { full_name?: string };
  release?: {
    tag_name?: string | null;
    name?: string | null;
    body?: string | null;
    published_at?: string | null;
  };
}

export interface ReleaseMarker {
  site: string;
  ts: number;
  name: string;
  description: string;
}

/** Only a freshly published release on a tracked site becomes a marker. */
export function toReleaseMarker(
  payload: ReleaseWebhookPayload,
  now = Date.now(),
): ReleaseMarker | null {
  if (payload.action !== "published") return null;
  const repo = payload.repository?.full_name;
  const site = repo ? SITE_IDS[repo] : undefined;
  const rel = payload.release;
  if (!site || !rel) return null;

  const tag = (rel.tag_name ?? "").trim();
  const title = (rel.name ?? "").trim();
  const base = tag || title;
  if (!base) return null;
  const name = (
    tag && title && title !== tag ? `${tag} · ${title}` : base
  ).slice(0, 120);
  const description = (rel.body ?? "").trim().slice(0, 2000);
  const parsed = rel.published_at ? Date.parse(rel.published_at) : Number.NaN;
  return {
    site,
    ts: Number.isFinite(parsed) ? parsed : now,
    name,
    description,
  };
}

export async function postRelease(
  token: string,
  marker: ReleaseMarker,
): Promise<Response> {
  return fetch(TALLY_RELEASES_URL, {
    method: "POST",
    headers: {
      "content-type": "application/json",
      authorization: `Bearer ${token}`,
    },
    body: JSON.stringify(marker),
    // GitHub gives up on a webhook after 10 s; answer it before that.
    signal: AbortSignal.timeout(8000),
  });
}
