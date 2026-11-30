export type Family = 'fable' | 'opus' | 'sonnet' | 'haiku'
export type Role = 'orchestrator' | 'worker' | 'naming'
export type BillingPolicy = 'subscription-only' | 'ask' | 'allow-paid'
export type Strategy = 'conservative' | 'balanced' | 'aggressive' | 'adaptive'
export type PresetId = 'economy' | 'balanced' | 'advanced' | 'max-quality' | 'custom' | 'standard'
/** How the account pays, as far as the session can tell. */
export type Billing = 'subscription' | 'api' | 'cloud' | 'unknown'
/** What the person confirmed about a model on this account. */
export type Attestation = 'included' | 'promotional' | 'promo-credits' | 'paid'
export type ModelStatus = Attestation | 'limit' | 'unavailable' | 'restricted' | 'unknown'
export type Verdict = 'allow' | 'ask' | 'deny'

export type Observation = {
  /** The provider error kind (StopFailure's), absent after a success. */
  error?: string
  at: number
  /** The model id the provider answered with. */
  resolvedId?: string
}

export type Window = { kind: string; percentUsed: number; resetsAt?: string }

export type Facts = {
  accountKey: string
  authKind: string
  billing: Billing
  /** Why billing reads as it does, for the UI. */
  billingSource: string
  windows: Window[]
  limitReached: boolean
  orgType?: string
  allowedModels?: string[]
  nativeModel?: string
  observed: Partial<Record<Family, Observation>>
  attest: Partial<Record<Family, Attestation>>
  refreshedAt: number
}

export type Config = {
  preset: PresetId
  roles: Record<Role, Family>
  billing: BillingPolicy
  strategy: Strategy
  autoFallback: boolean
  approvedFallbacks: Family[]
  spendLimitUsd: number
  maxParallel: number
  maxDepth: number
  namingMode: 'local' | 'model'
  showIndicator: boolean
}

export type Decision = { verdict: Verdict; status: ModelStatus; reason: string }

export type Route = {
  role: Role
  requested: Family
  family?: Family
  verdict: Verdict
  reason: string
  isFallback: boolean
}

export type Tokens = {
  input: number
  output: number
  cacheRead: number
  cacheWrite: number
  requests: number
}

export type Usage = {
  startedAt: number
  byRole: Record<Role | 'other', Tokens>
  byFamily: Record<string, Tokens>
  failed: number
  delegations: number
  denied: number
  fallbacks: number
}

export type Worker = {
  id: string
  model: string
  description: string
  startedAt: number
  state: 'running' | 'done' | 'failed'
}

/** What actually ran; `nativePick` is a Sonnet or Haiku pick in /model that pauses the orchestrator reroute. */
export type Effective = { orchestrator?: string; naming?: string; nativePick?: string }

declare module 'claude-code' {
  interface PluginState {
    'model-orchestrator': {
      facts: Shaped<Facts | null>
      config: Shaped<Config | null>
      route: Shaped<Route | null>
      usage: Shaped<Usage | null>
      workers: Shaped<Worker[]>
      claims: Record<string, string>
      approvals: Partial<Record<Family, 'session' | 'denied'>>
      effective: Effective
      view: 'models' | 'usage'
      scope: 'global' | 'project'
      notice: string | null
      titled: boolean
    }
  }
}
