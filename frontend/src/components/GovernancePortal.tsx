import React, { useRef, useState } from 'react';

export type VotingMode = 'TokenWeighted' | 'Quadratic';
export type ProposalStatus = 'Active' | 'Approved' | 'Rejected' | 'Queued' | 'Executed';

export interface DaoProposal {
  id: number;
  title: string;
  description: string;
  proposer: string;
  parameterKey: string;
  parameterValue: number;
  treasuryAmount: number;
  treasuryRecipient?: string;
  votesFor: number;
  votesAgainst: number;
  votingMode: VotingMode;
  executionEta?: string;
  status: ProposalStatus;
}

const INITIAL_PROPOSALS: DaoProposal[] = [
  {
    id: 1,
    title: 'SIP-01: Adjust Solar Feed-in Tariff Rate',
    description: 'Update grid feed-in reward multiplier from 1.10x to 1.25x during peak demand hours.',
    proposer: 'GD7X...9K2A',
    parameterKey: 'FEED_IN_RATE',
    parameterValue: 125,
    treasuryAmount: 0,
    votesFor: 1420,
    votesAgainst: 310,
    votingMode: 'Quadratic',
    executionEta: '2026-10-18T12:00:00Z',
    status: 'Active',
  },
  {
    id: 2,
    title: 'SIP-02: Community Microgrid Battery Grant',
    description: 'Allocate 25,000 SOLAR from DAO Treasury to fund reserve storage nodes.',
    proposer: 'GA4M...3P8Q',
    parameterKey: 'GRANT_ALLOC',
    parameterValue: 1,
    treasuryAmount: 25000,
    treasuryRecipient: 'GB9R...7L1W',
    votesFor: 2890,
    votesAgainst: 420,
    votingMode: 'TokenWeighted',
    executionEta: '2026-10-17T08:00:00Z',
    status: 'Queued',
  },
];

/** Inbound sGOV delegations to the connected voter (#1378). */
export interface InboundDelegation {
  delegator: string;
  tokens: number;
}

export type CommonRuleType = 'PeakQuota' | 'PriorityTier' | 'AccessHours';
export type CommonRuleStatus = 'Pending' | 'Passed' | 'Rejected';

/** Energy commons rule proposal voted on by resource co-owners (#1382). */
export interface CommonRuleProposal {
  id: number;
  resourceId: number;
  ruleType: CommonRuleType;
  params: string;
  votesFor: number;
  votesAgainst: number;
  coOwners: number;
  endsAt: number;
  status: CommonRuleStatus;
}

const COMMON_RULE_WINDOW_MS = 48 * 60 * 60 * 1000;

/** Effective voting power = own tokens + every token delegated in (0 while delegating out). */
export function effectiveVotingPower(
  ownTokens: number,
  inbound: InboundDelegation[],
  delegatee: string | null
): number {
  if (delegatee) return 0;
  return ownTokens + inbound.reduce((sum, d) => sum + d.tokens, 0);
}

/** Resolve a commons proposal: >50% of co-owners passes; expiry auto-rejects. */
export function resolveCommonRule(p: CommonRuleProposal, now = Date.now()): CommonRuleStatus {
  if (p.status !== 'Pending') return p.status;
  if (p.votesFor * 2 > p.coOwners) return 'Passed';
  if (p.votesAgainst * 2 >= p.coOwners || now > p.endsAt) return 'Rejected';
  return 'Pending';
}

export const GovernancePortal: React.FC = () => {
  const [proposals, setProposals] = useState<DaoProposal[]>(INITIAL_PROPOSALS);
  const [userTokens, setUserTokens] = useState<number>(400);
  const [treasuryBalance, setTreasuryBalance] = useState<number>(150000);
  const [title, setTitle] = useState('');
  const [description, setDescription] = useState('');
  const [parameterKey, setParameterKey] = useState('GRID_FEE_BPS');
  const [parameterValue, setParameterValue] = useState<number>(50);
  const [treasuryAmount, setTreasuryAmount] = useState<number>(0);
  const [votingMode, setVotingMode] = useState<VotingMode>('Quadratic');
  const [tokenCommit, setTokenCommit] = useState<number>(100);
  const [confirmingIds, setConfirmingIds] = useState<number[]>([]);
  const votesInFlight = useRef<Set<number>>(new Set());

  // #1378 — liquid democracy
  const [delegatee, setDelegatee] = useState<string | null>(null);
  const [delegateInput, setDelegateInput] = useState('');
  const [delegateError, setDelegateError] = useState<string | null>(null);
  const [inboundDelegations] = useState<InboundDelegation[]>([
    { delegator: 'GC3F...8WQZ', tokens: 120 },
    { delegator: 'GDL2...4HNA', tokens: 80 },
  ]);
  const effectivePower = effectiveVotingPower(userTokens, inboundDelegations, delegatee);

  const handleDelegate = (e: React.FormEvent) => {
    e.preventDefault();
    const target = delegateInput.trim();
    if (!target) return;
    if (target === 'GUSER...DAO1') {
      setDelegateError('Cannot delegate to yourself');
      return;
    }
    if (inboundDelegations.some((d) => d.delegator === target)) {
      setDelegateError('CircularDelegation: this address already delegates to you');
      return;
    }
    setDelegateError(null);
    setDelegatee(target);
    setDelegateInput('');
  };

  // #1382 — energy commons collective-choice rules
  const [commonRules, setCommonRules] = useState<CommonRuleProposal[]>([
    {
      id: 1,
      resourceId: 1,
      ruleType: 'PeakQuota',
      params: '500 W per member',
      votesFor: 2,
      votesAgainst: 0,
      coOwners: 5,
      endsAt: Date.now() + COMMON_RULE_WINDOW_MS,
      status: 'Pending',
    },
  ]);
  const [ruleType, setRuleType] = useState<CommonRuleType>('PeakQuota');
  const [ruleParams, setRuleParams] = useState('');
  const [votedRules, setVotedRules] = useState<number[]>([]);

  const handleProposeRule = (e: React.FormEvent) => {
    e.preventDefault();
    if (!ruleParams.trim()) return;
    setCommonRules((prev) => [
      {
        id: prev.length + 1,
        resourceId: 1,
        ruleType,
        params: ruleParams.trim(),
        votesFor: 0,
        votesAgainst: 0,
        coOwners: 5,
        endsAt: Date.now() + COMMON_RULE_WINDOW_MS,
        status: 'Pending',
      },
      ...prev,
    ]);
    setRuleParams('');
  };

  const handleRuleVote = (id: number, approve: boolean) => {
    if (votedRules.includes(id)) return;
    setVotedRules((prev) => [...prev, id]);
    setCommonRules((prev) =>
      prev.map((r) => {
        if (r.id !== id || resolveCommonRule(r) !== 'Pending') return r;
        const next = {
          ...r,
          votesFor: approve ? r.votesFor + 1 : r.votesFor,
          votesAgainst: approve ? r.votesAgainst : r.votesAgainst + 1,
        };
        return { ...next, status: resolveCommonRule(next) };
      })
    );
  };

  const computeVotingPower = (tokens: number, mode: VotingMode) => {
    if (mode === 'Quadratic') {
      return Math.floor(Math.sqrt(Math.max(0, tokens)));
    }
    return tokens;
  };

  const handleCreateProposal = (e: React.FormEvent) => {
    e.preventDefault();
    if (!title.trim()) return;
    const next: DaoProposal = {
      id: proposals.length + 1,
      title,
      description,
      proposer: 'GUSER...DAO1',
      parameterKey,
      parameterValue,
      treasuryAmount,
      votesFor: 0,
      votesAgainst: 0,
      votingMode,
      status: 'Active',
    };
    setProposals([next, ...proposals]);
    setTitle('');
    setDescription('');
  };

  const handleVote = async (id: number, support: boolean) => {
    const target = proposals.find((p) => p.id === id);
    if (!target || target.status !== 'Active' || votesInFlight.current.has(id)) {
      return;
    }

    votesInFlight.current.add(id);
    if (delegatee || tokenCommit > effectivePower) return;
    const weight = computeVotingPower(tokenCommit, target.votingMode);

    // Show the vote immediately, then reconcile it with the server in the background.
    setProposals((prev) =>
      prev.map((p) => {
        if (p.id !== id || p.status !== 'Active') return p;
        return {
          ...p,
          votesFor: support ? p.votesFor + weight : p.votesFor,
          votesAgainst: !support ? p.votesAgainst + weight : p.votesAgainst,
        };
      })
    );
    setConfirmingIds((prev) => (prev.includes(id) ? prev : [...prev, id]));

    try {
      const response = await fetch(`/api/governance/proposals/${id}`);
      if (!response.ok) return;

      const data = await response.json();
      const votesFor = data?.votesFor ?? data?.proposal?.votesFor;
      const votesAgainst = data?.votesAgainst ?? data?.proposal?.votesAgainst;
      if (typeof votesFor === 'number' || typeof votesAgainst === 'number') {
        setProposals((prev) =>
          prev.map((p) =>
            p.id === id
              ? {
                  ...p,
                  votesFor: typeof votesFor === 'number' ? votesFor : p.votesFor,
                  votesAgainst:
                    typeof votesAgainst === 'number' ? votesAgainst : p.votesAgainst,
                }
              : p
          )
        );
      }
    } catch {
      // Keep the optimistic counts if the confirmation request fails.
    } finally {
      votesInFlight.current.delete(id);
      setConfirmingIds((prev) => prev.filter((voteId) => voteId !== id));
    }
  };

  const handleExecute = (id: number) => {
    setProposals((prev) =>
      prev.map((p) => {
        if (p.id !== id || p.status !== 'Queued') return p;
        if (p.treasuryAmount > 0) {
          setTreasuryBalance((b) => Math.max(0, b - p.treasuryAmount));
        }
        return { ...p, status: 'Executed' };
      })
    );
  };

  return (
    <div className="p-6 max-w-6xl mx-auto space-y-6">
      <header className="flex flex-wrap justify-between items-center border-b pb-4">
        <div>
          <h1 className="text-2xl font-bold">Stellar Solar Grid DAO Governance</h1>
          <p className="text-sm text-gray-600">
            Decentralized parameter governance, quadratic voting, and time-locked treasury management
          </p>
        </div>
        <div className="flex gap-4 mt-2 sm:mt-0">
          <div className="bg-amber-50 border border-amber-200 rounded px-4 py-2">
            <span className="text-xs uppercase text-amber-700 block">Your Governance Balance</span>
            <span className="text-lg font-semibold">{userTokens} sGOV</span>
          </div>
          <div className="bg-blue-50 border border-blue-200 rounded px-4 py-2">
            <span className="text-xs uppercase text-blue-700 block">Effective Voting Power</span>
            <span className="text-lg font-semibold" data-testid="effective-power">{effectivePower} sGOV</span>
            <span className="text-xs text-gray-600 block">
              {delegatee ? `Delegated to ${delegatee}` : 'Not delegating'}
            </span>
          </div>
          <div className="bg-emerald-50 border border-emerald-200 rounded px-4 py-2">
            <span className="text-xs uppercase text-emerald-700 block">DAO Treasury</span>
            <span className="text-lg font-semibold">{treasuryBalance.toLocaleString()} SOLAR</span>
          </div>
        </div>
      </header>

      <section className="grid grid-cols-1 md:grid-cols-3 gap-6">
        <form onSubmit={handleCreateProposal} className="border rounded-lg p-4 space-y-3 bg-white shadow-sm">
          <h2 className="text-lg font-semibold">Create Proposal</h2>
          <div>
            <label className="block text-xs font-medium">Title</label>
            <input
              value={title}
              onChange={(e) => setTitle(e.target.value)}
              placeholder="SIP-03: Upgrade Grid Parameter"
              className="w-full border rounded px-2 py-1 text-sm"
              required
            />
          </div>
          <div>
            <label className="block text-xs font-medium">Description</label>
            <textarea
              value={description}
              onChange={(e) => setDescription(e.target.value)}
              placeholder="Rationale and technical impact..."
              className="w-full border rounded px-2 py-1 text-sm"
              rows={3}
            />
          </div>
          <div className="grid grid-cols-2 gap-2">
            <div>
              <label className="block text-xs font-medium">Parameter Key</label>
              <input
                value={parameterKey}
                onChange={(e) => setParameterKey(e.target.value)}
                className="w-full border rounded px-2 py-1 text-sm"
              />
            </div>
            <div>
              <label className="block text-xs font-medium">Target Value</label>
              <input
                type="number"
                value={parameterValue}
                onChange={(e) => setParameterValue(Number(e.target.value))}
                className="w-full border rounded px-2 py-1 text-sm"
              />
            </div>
          </div>
          <div className="grid grid-cols-2 gap-2">
            <div>
              <label className="block text-xs font-medium">Treasury Request</label>
              <input
                type="number"
                value={treasuryAmount}
                onChange={(e) => setTreasuryAmount(Number(e.target.value))}
                className="w-full border rounded px-2 py-1 text-sm"
              />
            </div>
            <div>
              <label className="block text-xs font-medium">Voting Mechanism</label>
              <select
                value={votingMode}
                onChange={(e) => setVotingMode(e.target.value as VotingMode)}
                className="w-full border rounded px-2 py-1 text-sm"
              >
                <option value="Quadratic">Quadratic Voting</option>
                <option value="TokenWeighted">Token-Weighted</option>
              </select>
            </div>
          </div>
          <button
            type="submit"
            className="w-full bg-blue-600 text-white rounded py-2 text-sm font-medium hover:bg-blue-700"
          >
            Submit Proposal
          </button>
        </form>

        <div className="md:col-span-2 space-y-4">
          <div className="flex items-center justify-between bg-gray-50 p-3 rounded border">
            <span className="text-sm font-medium">Tokens to commit per vote:</span>
            <input
              type="number"
              min={1}
              max={effectivePower}
              value={tokenCommit}
              onChange={(e) => setTokenCommit(Number(e.target.value))}
              className="border rounded px-2 py-1 text-sm w-28"
            />
            <span className="text-xs text-gray-500">
              Quadratic Power: {computeVotingPower(tokenCommit, 'Quadratic')} votes | Weighted: {tokenCommit} votes
            </span>
          </div>

          {proposals.map((prop) => (
            <div key={prop.id} className="border rounded-lg p-4 bg-white shadow-sm space-y-2">
              <div className="flex justify-between items-start">
                <div>
                  <span className="text-xs px-2 py-0.5 rounded bg-blue-100 text-blue-800 mr-2">
                    {prop.votingMode}
                  </span>
                  <span className="text-xs px-2 py-0.5 rounded bg-gray-100 text-gray-800">
                    {prop.status}
                  </span>
                  <h3 className="text-base font-bold mt-1">{prop.title}</h3>
                </div>
                <span className="text-xs text-gray-500">Proposer: {prop.proposer}</span>
              </div>
              <p className="text-sm text-gray-700">{prop.description}</p>
              <div className="text-xs text-gray-600 flex flex-wrap gap-4">
                <span>
                  Parameter: <strong>{prop.parameterKey} = {prop.parameterValue}</strong>
                </span>
                {prop.treasuryAmount > 0 && (
                  <span>
                    Treasury Request: <strong>{prop.treasuryAmount.toLocaleString()} SOLAR</strong>
                  </span>
                )}
                {prop.executionEta && <span>Timelock ETA: {prop.executionEta}</span>}
              </div>

              <div className="flex items-center justify-between pt-2 border-t">
                <div className="text-xs space-x-4">
                  <span className="text-green-700 font-semibold">For: {prop.votesFor}</span>
                  <span className="text-red-700 font-semibold">Against: {prop.votesAgainst}</span>
                  {confirmingIds.includes(prop.id) && (
                    <span className="text-gray-500">Confirming vote…</span>
                  )}
                </div>
                <div className="space-x-2">
                  {prop.status === 'Active' && (
                    <>
                      <button
                        onClick={() => handleVote(prop.id, true)}
                        disabled={confirmingIds.includes(prop.id)}
                        className="px-3 py-1 bg-green-600 text-white rounded text-xs disabled:opacity-50 disabled:cursor-not-allowed"
                      >
                        Vote For
                      </button>
                      <button
                        onClick={() => handleVote(prop.id, false)}
                        disabled={confirmingIds.includes(prop.id)}
                        className="px-3 py-1 bg-red-600 text-white rounded text-xs disabled:opacity-50 disabled:cursor-not-allowed"
                      >
                        Vote Against
                      </button>
                    </>
                  )}
                  {prop.status === 'Queued' && (
                    <button
                      onClick={() => handleExecute(prop.id)}
                      className="px-3 py-1 bg-indigo-600 text-white rounded text-xs"
                    >
                      Execute Timelocked Proposal
                    </button>
                  )}
                </div>
              </div>
            </div>
          ))}
        </div>
      </section>

      <section className="grid grid-cols-1 md:grid-cols-3 gap-6">
        <div className="border rounded-lg p-4 space-y-3 bg-white shadow-sm">
          <h2 className="text-lg font-semibold">Vote Delegation</h2>
          <p className="text-xs text-gray-600">
            Own {userTokens} sGOV + {inboundDelegations.reduce((s, d) => s + d.tokens, 0)} delegated in.
            Revoking applies to proposals not yet voted.
          </p>
          <ul className="text-xs text-gray-700 space-y-1">
            {inboundDelegations.map((d) => (
              <li key={d.delegator}>
                {d.delegator}: <strong>{d.tokens} sGOV</strong>
              </li>
            ))}
          </ul>
          {delegatee ? (
            <div className="space-y-2">
              <p className="text-sm">
                Delegatee: <strong>{delegatee}</strong>
              </p>
              <button
                type="button"
                onClick={() => setDelegatee(null)}
                className="w-full bg-gray-700 text-white rounded py-2 text-sm"
              >
                Undelegate
              </button>
            </div>
          ) : (
            <form onSubmit={handleDelegate} className="space-y-2">
              <input
                value={delegateInput}
                onChange={(e) => setDelegateInput(e.target.value)}
                placeholder="Delegatee address (G...)"
                className="w-full border rounded px-2 py-1 text-sm"
              />
              <button type="submit" className="w-full bg-blue-600 text-white rounded py-2 text-sm">
                Delegate
              </button>
            </form>
          )}
          {delegateError && <p className="text-xs text-red-600">{delegateError}</p>}
        </div>

        <div className="md:col-span-2 border rounded-lg p-4 space-y-3 bg-white shadow-sm">
          <h2 className="text-lg font-semibold">Energy Commons Rules</h2>
          <form onSubmit={handleProposeRule} className="flex flex-wrap gap-2">
            <select
              value={ruleType}
              onChange={(e) => setRuleType(e.target.value as CommonRuleType)}
              className="border rounded px-2 py-1 text-sm"
            >
              <option value="PeakQuota">Peak quota (W/member)</option>
              <option value="PriorityTier">Priority tier</option>
              <option value="AccessHours">Access hours</option>
            </select>
            <input
              value={ruleParams}
              onChange={(e) => setRuleParams(e.target.value)}
              placeholder="Parameters, e.g. 500 W or 08:00-18:00"
              className="flex-1 border rounded px-2 py-1 text-sm"
            />
            <button type="submit" className="bg-blue-600 text-white rounded px-3 py-1 text-sm">
              Propose Rule
            </button>
          </form>
          {commonRules.map((r) => {
            const status = resolveCommonRule(r);
            return (
              <div key={r.id} className="border rounded p-3 text-sm flex justify-between items-center">
                <div>
                  <span className="text-xs px-2 py-0.5 rounded bg-gray-100 mr-2">{status}</span>
                  <strong>{r.ruleType}</strong>: {r.params}
                  <div className="text-xs text-gray-600">
                    For {r.votesFor} / Against {r.votesAgainst} of {r.coOwners} co-owners · closes{' '}
                    {new Date(r.endsAt).toLocaleString()}
                  </div>
                </div>
                {status === 'Pending' && !votedRules.includes(r.id) && (
                  <div className="space-x-2">
                    <button
                      onClick={() => handleRuleVote(r.id, true)}
                      className="px-3 py-1 bg-green-600 text-white rounded text-xs"
                    >
                      Approve
                    </button>
                    <button
                      onClick={() => handleRuleVote(r.id, false)}
                      className="px-3 py-1 bg-red-600 text-white rounded text-xs"
                    >
                      Reject
                    </button>
                  </div>
                )}
              </div>
            );
          })}
        </div>
      </section>
    </div>
  );
};

export default GovernancePortal;
