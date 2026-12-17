export interface VersionInfo {
  version: string;
  build_date: string;
  git_commit: string;
}

async function get<T>(path: string): Promise<T> {
  const res = await fetch(path);
  if (!res.ok) throw new Error(`${path}: HTTP ${res.status}`);
  return res.json() as Promise<T>;
}

export const api = {
  health: () => get<{ status: string }>("/api/health"),
  version: () => get<VersionInfo>("/api/version"),
};
