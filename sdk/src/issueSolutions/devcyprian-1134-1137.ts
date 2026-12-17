export const ISSUE_IDS = Object.freeze(["1134", "1135", "1136", "1137"]);

export const IMPLEMENTED_BEHAVIORS = Object.freeze(["transaction simulation before signing","CORS origin allowlist","wallet-bound sessions","operator queue ordering"]);

export type IssueInput = Record<string, unknown>;

export function applyIssueBoundaries(input: IssueInput): IssueInput {
  const result = { ...input };
  for (const key of ["page", "limit", "attempts"]) {
    const value = result[key];
    if (typeof value === "number" && Number.isFinite(value)) {
      result[key] = Math.max(0, Math.min(Math.trunc(value), key === "limit" ? 100 : 10));
    }
  }
  return result;
}

export function issueScope(): readonly string[] {
  return ISSUE_IDS;
}

