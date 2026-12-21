/** kind: German (docs/i18n/GLOSSARY.de.md); every key of en/kind.ts. */
import type en from '../en/kind';

export default {
  'kind.count': "{n, plural, one {# {type, select, Server {Server} Swarm {Swarm} App {App} Build {Build} Workflow {Workflow} Blueprint {Blueprint} NotificationChannel {Kanal} Sandbox {Sandbox} System {Core} other {{type}}}} other {# {type, select, Server {Server} Swarm {Swarms} App {Apps} Build {Builds} Workflow {Workflows} Blueprint {Blueprints} NotificationChannel {Kanäle} Sandbox {Sandboxes} System {Core} other {{type}}}}}",
  'kind.name': "{type, select, Server {Server} Swarm {Swarm} App {App} Build {Build} Workflow {Workflow} Blueprint {Blueprint} NotificationChannel {Benachrichtigungskanal} Sandbox {Sandbox} Container {Container} User {Benutzer} UserGroup {Gruppe} Role {Rolle} Session {Sitzung} Secret {Secret} SecretEnvironment {Secret-Umgebung} SecretShare {Link zum Teilen} SecurityPolicy {Sicherheitsrichtlinie} ApiKey {API-Key} AuditSink {Audit-Sink} Invitation {Einladung} OnboardingKey {Onboarding-Key} ScimConnection {Provisioning-Verbindung} System {Core} other {{type}}}",
  'kind.names': "{type, select, Server {Server} Swarm {Swarms} App {Apps} Build {Builds} Workflow {Workflows} Blueprint {Blueprints} NotificationChannel {Benachrichtigungskanäle} Sandbox {Sandboxes} System {Core} other {{type}}}",
  'kind.word': "{type, select, Server {Server} Swarm {Swarm} App {App} Build {Build} Workflow {Workflow} Blueprint {Blueprint} NotificationChannel {Kanal} Sandbox {Sandbox} System {Core} other {{type}}}",
  'kind.words': "{type, select, Server {Server} Swarm {Swarms} App {Apps} Build {Builds} Workflow {Workflows} Blueprint {Blueprints} NotificationChannel {Kanäle} Sandbox {Sandboxes} System {Core} other {{type}}}",
} satisfies Partial<Record<keyof typeof en, string>>;
