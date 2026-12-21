/** Extract handler return types during development so Core does not need the TypeScript compiler at runtime. */
import { join } from 'node:path';
import ts from '@typescript/typescript6';

const printer = ts.createPrinter({ removeComments: true, newLine: ts.NewLineKind.LineFeed });

/** JSON drops undefined properties. The top-level handler in server.ts returns null for an absent result. */
function jsonType(type: ts.TypeNode, file: ts.SourceFile) {
  const undefinedType = (t: ts.TypeNode) => t.kind === ts.SyntaxKind.UndefinedKeyword || t.kind === ts.SyntaxKind.VoidKeyword;
  const transform: ts.TransformerFactory<ts.TypeNode> = (ctx) => {
    const f = ctx.factory;
    const visit: ts.Visitor = (node) => {
      if (ts.isPropertySignature(node) && node.type) {
        if (undefinedType(node.type)) return undefined;
        if (ts.isUnionTypeNode(node.type) && node.type.types.some(undefinedType)) {
          const values = node.type.types.filter((value) => !undefinedType(value));
          if (!values.length) return undefined;
          node = f.updatePropertySignature(
            node,
            node.modifiers,
            node.name,
            f.createToken(ts.SyntaxKind.QuestionToken),
            f.createUnionTypeNode(values),
          );
        }
      }
      return ts.visitEachChild(node, visit, ctx);
    };
    return (result) => {
      const nullable = (part: ts.TypeNode) => (undefinedType(part) ? f.createLiteralTypeNode(f.createNull()) : part);
      const root = ts.isUnionTypeNode(result) ? f.createUnionTypeNode(result.types.map(nullable)) : nullable(result);
      return ts.visitNode(root, visit, ts.isTypeNode)!;
    };
  };
  const rendered = ts.transform(type, [transform]);
  try {
    return printer.printNode(ts.EmitHint.Unspecified, rendered.transformed[0], file).replace(/\s*\n\s*/g, ' ');
  } finally {
    rendered.dispose();
  }
}

export function inferredResults(root: string, explicit: Record<string, string>) {
  const core = join(root, 'packages/core');
  const config = ts.readConfigFile(join(core, 'tsconfig.json'), ts.sys.readFile);
  if (config.error) throw new Error(ts.flattenDiagnosticMessageText(config.error.messageText, '\n'));
  const { fileNames, options } = ts.parseJsonConfigFileContent({ ...config.config, include: ['src'] }, ts.sys, core);
  const program = ts.createProgram(fileNames, options);
  const checker = program.getTypeChecker();
  const api = program.getSourceFile(join(core, 'src/api.ts'));
  if (!api) throw new Error('Cannot find the Core API registry');
  const resources = program.getSourceFile(join(core, 'src/resources.ts'));
  const inferred = new Map<string, string>();
  const facts = new Map<string, string>();
  function resultOf(name: string, handler: ts.Node, handlerType = checker.getTypeAtLocation(handler)) {
    const sig = handlerType.getCallSignatures()[0];
    const result = sig && checker.getAwaitedType(checker.getReturnTypeOfSignature(sig));
    if (!result || result.flags & (ts.TypeFlags.Any | ts.TypeFlags.Unknown | ts.TypeFlags.Never))
      throw new Error(`${name} needs a declared JSON result in openapi-results.ts or a more specific handler type`);
    const type = checker.typeToTypeNode(
      result,
      handler,
      ts.NodeBuilderFlags.NoTruncation | ts.NodeBuilderFlags.UseAliasDefinedOutsideCurrentScope,
    );
    if (!type) throw new Error('Cannot infer the result of ' + name);
    const text = jsonType(type, handler.getSourceFile());
    if (/\bimport\s*\(|\btypeof\b|=>/.test(text)) throw new Error(`${name} needs a portable result type in openapi-results.ts`);
    return text;
  }
  function register(node: ts.CallExpression) {
    if (!ts.isIdentifier(node.expression)) return;
    const fn = node.expression.text;
    if (fn !== 'defineResourceType' && fn !== 'read' && fn !== 'write') return;
    const [key, handler] = node.arguments;
    if (!key || !handler || !ts.isStringLiteral(key)) return;
    const name = key.text;
    const source = checker.getResolvedSignature(node)?.declaration?.getSourceFile();
    if (fn !== 'defineResourceType') {
      if (source === api && name !== 'ListAllResources' && !Object.hasOwn(explicit, name)) inferred.set(name, resultOf(name, handler));
      return;
    }
    if (!resources || source !== resources) return;
    const info = checker.getTypeAtLocation(handler).getProperty('listInfo');
    if (!info) return;
    if (facts.has(name)) throw new Error('Duplicate listInfo for ' + name);
    facts.set(name, resultOf(name + 'ListInfo', handler, checker.getTypeOfSymbolAtLocation(info, handler)));
  }
  function visit(node: ts.Node) {
    if (ts.isCallExpression(node)) register(node);
    ts.forEachChild(node, visit);
  }
  for (const file of fileNames) {
    const src = program.getSourceFile(file);
    if (src && !src.isDeclarationFile) visit(src);
  }
  const lines = (types: Map<string, string>) => [...types.keys()].sort().map((name) => `  ${name}: ${JSON.stringify(types.get(name))},`);
  return [
    '// Generated by npm run api:calls from the API handlers and resource list hooks. Do not edit.',
    'export const INFERRED_RESULTS: Record<string, string> = {',
    ...lines(inferred),
    '};',
    '',
    'export const LIST_INFO = {',
    ...lines(facts),
    '};',
    '',
  ].join('\n');
}
