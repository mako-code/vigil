import { renderAlertTemplate } from '../../../packages/shared/src/resources.ts';
import { parseYamlDocs, problemText, readSyncFiles, type SyncFile } from '../../../packages/shared/src/sync-format.ts';
import { readTemplateSource } from '../../../packages/shared/src/template-source.ts';

const fence = /^(?:`([^`\n]+\.ya?ml)`\r?\n\r?\n)?```(ya?ml|json)\b([^\n]*)\n([\s\S]*?)^```[ \t]*\r?$/gm;

function checkJson(contents: string, label: string) {
  if (label === '[alert-template]') {
    const { problems } = renderAlertTemplate(contents, {
      id: '1',
      delivery: '1-ops',
      type: 'Custom',
      level: 'Warning',
      resolved: false,
      title: 'The "shop" app',
      message: 'First line\nSecond line',
      target_type: 'App',
      target_name: 'shop',
      server: 'local',
      time: '12:00',
      link: 'https://example.com/',
    });
    return problems;
  }
  const value = JSON.parse(contents);
  return value?.vigil_templates === undefined ? [] : readTemplateSource(contents).skipped;
}

interface Example extends SyncFile {
  line: number;
}

export function checkExamples(pages: ReadonlyMap<string, string>) {
  const problems: string[] = [];
  let yaml = 0;
  let json = 0;
  let blueprints = 0;
  for (const [page, text] of pages) {
    // Files named above their fences form one walkthrough. Other examples stand on their own.
    const named: Example[] = [];
    function checkFiles(files: Example[]) {
      blueprints += files.length;
      const read = readSyncFiles(files, { unknownKeys: 'error' });
      for (const p of read.problems) {
        const start = files.find((f) => f.path === p.file)?.line ?? 1;
        problems.push(problemText({ ...p, file: page, line: start + (p.line ?? 1) - 1 }));
      }
    }

    for (const match of text.matchAll(fence)) {
      const [, path, language, label, contents] = match;
      const line = text.slice(0, match.index).split('\n').length + (path ? 3 : 1);
      const issue = (message: string) => problems.push(`${page}:${line}  ${message}`);
      try {
        if (language === 'json') {
          json++;
          checkJson(contents, label.trim()).forEach(issue);
          continue;
        }
        yaml++;
        const { docs, lc } = parseYamlDocs(contents);
        const invalid = docs.flatMap((doc) => [...doc.errors, ...doc.warnings])[0];
        if (invalid) {
          const at = lc.linePos(invalid.pos[0]);
          problems.push(`${page}:${line + at.line - 1}:${at.col}  ${invalid.message}`);
          continue;
        }
        if (path) named.push({ path, contents, line });
        else if (docs.some((d) => d.has('kind'))) checkFiles([{ path: 'example.yaml', contents, line }]);
      } catch (e) {
        issue(e instanceof Error ? e.message : String(e));
      }
    }
    if (named.length) checkFiles(named);
  }
  return { yaml, json, blueprints, problems };
}
