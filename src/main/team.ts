import type { Role } from '../shared/types.ts'

/** The roles of a new installation. What they are told is in resources/instructions. */
export const DEFAULT_ROLES: Pick<Role, 'id' | 'name' | 'kind'>[] = [
  { id: 'orchestrator', name: 'Orchestrator', kind: 'orchestrator' },
  { id: 'analyst', name: 'Analyst', kind: 'worker' },
  { id: 'architect', name: 'Architect', kind: 'worker' },
  { id: 'database', name: 'Database Engineer', kind: 'worker' },
  { id: 'implementor', name: 'Implementor', kind: 'worker' },
  { id: 'reviewer', name: 'Reviewer', kind: 'gate' },
  { id: 'tester', name: 'Tester', kind: 'gate' }
]
