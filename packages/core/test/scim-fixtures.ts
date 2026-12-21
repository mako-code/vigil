/**
 * What identity providers send a SCIM 2.0 server, as their own documentation records it: Okta's SCIM 2.0 provisioning
 * requests and Microsoft Entra ID's (Azure AD's) SCIM client requests. Each is the request as the provider writes it
 * (its spelling of operations, its extra schemas and attributes, its string booleans), with only the ids filled in by
 * the test. Kept as sent so a change that only works for a tidy request fails here.
 */
const USER = 'urn:ietf:params:scim:schemas:core:2.0:User';
const PATCH = 'urn:ietf:params:scim:api:messages:2.0:PatchOp';
const ENTERPRISE = 'urn:ietf:params:scim:schemas:extension:enterprise:2.0:User';

export const okta = {
  /** Okta looks for the account before it makes one */
  findUser: (userName: string) => `/Users?filter=${encodeURIComponent(`userName eq "${userName}"`)}&startIndex=1&count=100`,
  createUser: (userName: string, o: { given?: string; family?: string; externalId?: string } = {}) => ({
    schemas: [USER],
    userName,
    name: { givenName: o.given ?? 'Test', familyName: o.family ?? 'User' },
    emails: [{ primary: true, value: userName.includes('@') ? userName : `${userName}@okta.local`, type: 'work' }],
    displayName: `${o.given ?? 'Test'} ${o.family ?? 'User'}`,
    locale: 'en-US',
    externalId: o.externalId ?? '00ujl29u0le5T6Aj10h7',
    groups: [],
    // Okta sends a password when "Sync password" is on: a provisioned account never gets one
    password: '1mz050nq',
    active: true,
  }),
  /** a profile push: the whole resource, as Okta read it, with what changed */
  putUser: (id: string, userName: string, o: { given: string; family: string; active?: boolean }) => ({
    schemas: [USER],
    id,
    userName,
    name: { givenName: o.given, familyName: o.family },
    emails: [{ primary: true, value: userName.includes('@') ? userName : `${userName}@okta.local`, type: 'work' }],
    displayName: `${o.given} ${o.family}`,
    locale: 'en-US',
    externalId: '00ujl29u0le5T6Aj10h7',
    active: o.active ?? true,
    meta: { resourceType: 'User' },
  }),
  /** deactivating in Okta: an operation with no path */
  deactivate: { schemas: [PATCH], Operations: [{ op: 'replace', value: { active: false } }] },
  reactivate: { schemas: [PATCH], Operations: [{ op: 'replace', value: { active: true } }] },
  /** Okta asks for groups too when group push is on: there is no such endpoint here */
  findGroup: (displayName: string) => `/Groups?filter=${encodeURIComponent(`displayName eq "${displayName}"`)}&startIndex=1&count=100`,
  createGroup: (displayName: string) => ({ schemas: ['urn:ietf:params:scim:schemas:core:2.0:Group'], displayName, members: [] }),
};

export const entra = {
  findUser: (userName: string) => `/Users?filter=${encodeURIComponent(`userName eq "${userName}"`)}`,
  findByExternalId: (externalId: string) => `/Users?filter=${encodeURIComponent(`externalId eq "${externalId}"`)}`,
  createUser: (userName: string, externalId: string) => ({
    schemas: [USER, ENTERPRISE],
    externalId,
    userName,
    active: true,
    emails: [{ primary: true, type: 'work', value: `${userName.split('@')[0]}@testuser.com` }],
    meta: { resourceType: 'User' },
    name: { formatted: 'givenName familyName', familyName: 'familyName', givenName: 'givenName' },
    roles: [],
    [ENTERPRISE]: { department: 'Platform', manager: { value: '26118915-6090-4610-87e4-49d8ca9f808d' } },
  }),
  /** Entra writes the operation with a capital, and addresses one email by a filter */
  updateUser: {
    schemas: [PATCH],
    Operations: [
      { op: 'Replace', path: 'emails[type eq "work"].value', value: 'updatedEmail@microsoft.com' },
      { op: 'Replace', path: 'name.familyName', value: 'updatedFamilyName' },
      { op: 'Add', path: `${ENTERPRISE}:department`, value: 'Security' },
      { op: 'Replace', path: 'title', value: 'Engineer' },
    ],
  },
  /** ...and sends a boolean as the string "False" */
  disable: { schemas: [PATCH], Operations: [{ op: 'Replace', path: 'active', value: 'False' }] },
  enable: { schemas: [PATCH], Operations: [{ op: 'Replace', path: 'active', value: 'True' }] },
};
