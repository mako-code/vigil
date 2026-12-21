// A local stand-in for the places Diagnostics' reach probe asks (the git hosts and registries Core holds accounts for,
// plus the defaults): a Core started with VIGIL_REACH_PROBE_URL pointing here never probes the real ones. A git host
// answers 200, a registry's /v2/ 401 (as a real one does before sign-in).
//   node e2e/reach-standin.mjs [port-file]     listens on a free loopback port, writes it to port-file and prints it
import { createServer } from 'node:http';
import { writeFileSync } from 'node:fs';

const server = createServer((req, res) => res.writeHead(req.url?.startsWith('/registry/') ? 401 : 200).end());
server.listen(Number(process.env.PORT ?? 0), '127.0.0.1', () => {
  const port = String(server.address().port);
  if (process.argv[2]) writeFileSync(process.argv[2], port);
  console.log(port);
});
