import type { ResourceType } from '@vigil/shared';

/**
 * The rows of the "every resource of a type" grants (users and groups), by group. Every resource type is in one of
 * them (test/type-groups.test.ts holds it).
 */
export const TYPE_GROUP_TYPES: { id: 'infra' | 'apps' | 'auto'; types: ResourceType[] }[] = [
  { id: 'infra', types: ['Server', 'Swarm'] },
  { id: 'apps', types: ['App', 'Sandbox', 'Build'] },
  { id: 'auto', types: ['Workflow', 'Blueprint', 'NotificationChannel'] },
];
