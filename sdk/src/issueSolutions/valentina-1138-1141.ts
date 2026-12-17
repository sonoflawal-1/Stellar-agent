export const ISSUE_IDS = Object.freeze(["1138", "1139", "1140", "1141"]);

export const IMPLEMENTED_BEHAVIORS = Object.freeze(["accessible confirmation controls","spending ledger boundaries","provider health scoring","duplicate task suppression"]);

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

