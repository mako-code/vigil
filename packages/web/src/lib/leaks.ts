/**
 * Who is offered "Make it a secret" on a leak finding (components/LeakFindings.tsx): whoever may write a new secret
 * where the resource reads its secrets (its secret environment and folder). Core says so with the record
 * (`leaks_fixable`, beside `leaks`): Manage on that name by the Secrets grants; admins everywhere. Everyone else sees
 * the finding and not the action (docs/DESIGN_SYSTEM.md › Who may act: an action the person may not take is hidden).
 */
export const mayMakeSecrets = (record: { leaks_fixable?: boolean } | null | undefined): boolean => !!record?.leaks_fixable;
