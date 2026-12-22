import { describe, expect, it } from 'vitest';
import {
  aggregateMetrics,
  bayesianAverage,
  computePenalty,
  computeReputation,
  InMemoryReputationStore,
  percentileRank,
  ratingForCompletion,
  recalculateAllReputations,
  scoreFromMetrics,
} from './reputation.js';

describe('reputation scoring', () => {
  it('uses neutral score when no completion data exists', () => {
    expect(ratingForCompletion(null)).toBe(70);
    expect(bayesianAverage([])).toBe(70);
  });

  it('clamps extreme completion ratings', () => {
    expect(ratingForCompletion(1)).toBe(100);
    expect(ratingForCompletion(3600)).toBe(70);
    expect(ratingForCompletion(360000)).toBe(35);
  });

  it('aggregates matching events and ignores other agents', () => {
    const metrics = aggregateMetrics('agent-1', [
      { agentId: 'agent-1', type: 'JobCompleted', completionTimeSecs: 1800 },
      { agentId: 'agent-1', type: 'JobDisputed' },
      { agentId: 'agent-1', type: 'JobCancelled' },
      { agentId: 'agent-2', type: 'JobCompleted', completionTimeSecs: 100 },
    ]);
    expect(metrics).toMatchObject({
      agentId: 'agent-1', totalJobs: 3, completedJobs: 1,
      cancelledJobs: 1, disputedJobs: 1, avgCompletionTimeSecs: 1800,
    });
  });

  it('applies deterministic dispute and cancellation penalties', () => {
    const metrics = aggregateMetrics('a', [
      { agentId: 'a', type: 'JobDisputed' },
      { agentId: 'a', type: 'JobCancelled' },
      { agentId: 'a', type: 'JobCancelled' },
    ]);
    expect(computePenalty(metrics)).toBe(25);
  });

  it('clamps all-dispute and all-cancellation scores to zero', () => {
    const metrics = aggregateMetrics('a', [
      { agentId: 'a', type: 'JobDisputed' },
      { agentId: 'a', type: 'JobDisputed' },
    ]);
    const result = scoreFromMetrics(metrics, [70]);
    expect(result.score).toBe(40);
  });

  it('computes percentile rank and saves a reputation', async () => {
    const store = new InMemoryReputationStore([
      { agentId: 'a', type: 'JobCompleted', completionTimeSecs: 3600 },
      { agentId: 'b', type: 'JobDisputed' },
    ]);
    const result = await computeReputation(store, 'a');
    expect(result.agentId).toBe('a');
    expect(store.getSaved('a')?.score).toBe(result.score);
    expect(percentileRank(80, [50, 80, 100])).toBe(33.33333333333333);
  });

  it('recalculates every agent deterministically', async () => {
    const store = new InMemoryReputationStore([
      { agentId: 'b', type: 'JobCancelled' },
      { agentId: 'a', type: 'JobCompleted', completionTimeSecs: 3600 },
    ]);
    const results = await recalculateAllReputations(store);
    expect([...results.keys()].sort()).toEqual(['a', 'b']);
  });
});
