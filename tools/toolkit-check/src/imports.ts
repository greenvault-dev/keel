// The module specifiers a source file imports, read through guards' one parser. Type-only imports count: a
// package's layer and platform are held to its type imports as well.

import type { GuardFailure } from "@keel-kit/guards";
import { lineOfNode, parseSource, type SourceFile, walk } from "@keel-kit/guards";
import { ok, type Result } from "@keel-kit/result";

/** One import of a file. */
export interface ImportRef {
  readonly specifier: string;
  readonly line: number;
  /** `import type`, `export type ... from`, or an `import("...")` type. */
  readonly typeOnly: boolean;
  /** A re-export (`export ... from`). */
  readonly reexport: boolean;
}

type Node = Parameters<typeof walk>[0];

function stringValue(node: Node | null | undefined): string | undefined {
  if (node === null || node === undefined) return undefined;
  if (node.type === "StringLiteral") return node.value;
  if (node.type === "TemplateLiteral" && node.expressions.length === 0)
    return node.quasis[0]?.value.cooked ?? undefined;
  return undefined;
}

/**
 * Every static module specifier of a file: import and export-from declarations, dynamic `import()`,
 * `require()`, `import x = require()` and `import("...")` types. A file that does not parse is a guards
 * `parse` failure; inside a guards scan it also marks the report transient.
 */
export function importsOf(file: SourceFile): Result<readonly ImportRef[], GuardFailure> {
  const parsed = parseSource(file);
  if (!parsed.ok) return parsed;
  const out: ImportRef[] = [];
  const add = (specifier: string | undefined, node: Node, typeOnly: boolean, reexport = false) => {
    if (specifier !== undefined)
      out.push({ specifier, line: lineOfNode(node), typeOnly, reexport });
  };
  walk(parsed.value.program, (node) => {
    switch (node.type) {
      case "ImportDeclaration":
        add(
          node.source.value,
          node,
          node.importKind === "type" ||
            (node.specifiers.length > 0 &&
              node.specifiers.every(
                (s) => s.type === "ImportSpecifier" && s.importKind === "type",
              )),
        );
        break;
      case "ExportNamedDeclaration":
        if (node.source !== null && node.source !== undefined)
          add(
            node.source.value,
            node,
            node.exportKind === "type" ||
              (node.specifiers.length > 0 &&
                node.specifiers.every(
                  (s) => s.type === "ExportSpecifier" && s.exportKind === "type",
                )),
            true,
          );
        break;
      case "ExportAllDeclaration":
        add(node.source.value, node, node.exportKind === "type", true);
        break;
      case "ImportExpression":
        add(stringValue(node.source), node, false);
        break;
      case "CallExpression":
        if (
          node.callee.type === "Import" ||
          (node.callee.type === "Identifier" && node.callee.name === "require")
        ) {
          const first = node.arguments[0];
          if (first !== undefined && first.type !== "ArgumentPlaceholder")
            add(stringValue(first), node, false);
        }
        break;
      case "TSExternalModuleReference":
        add(node.expression.value, node, false);
        break;
      case "TSImportType":
        add(node.source.value, node, true);
        break;
      default:
        break;
    }
  });
  return ok(out);
}

/** The names a module exports directly (declarations and specifiers), and the specifiers of `export *`. */
export interface ExportsOf {
  readonly names: readonly string[];
  readonly starFrom: readonly string[];
  /** True when every statement of the file is an `export ... from` re-export. */
  readonly onlyReexports: boolean;
}

export function exportsOf(file: SourceFile): Result<ExportsOf, GuardFailure> {
  const parsed = parseSource(file);
  if (!parsed.ok) return parsed;
  const names: string[] = [];
  const starFrom: string[] = [];
  let onlyReexports = parsed.value.program.body.length > 0;
  for (const statement of parsed.value.program.body) {
    if (statement.type === "ExportAllDeclaration") {
      starFrom.push(statement.source.value);
      continue;
    }
    if (statement.type === "ExportNamedDeclaration") {
      if (statement.source === null || statement.source === undefined) onlyReexports = false;
      for (const specifier of statement.specifiers) {
        const exported = specifier.exported;
        names.push(exported.type === "Identifier" ? exported.name : exported.value);
      }
      const declaration = statement.declaration;
      if (declaration !== null && declaration !== undefined) {
        if (declaration.type === "VariableDeclaration") {
          for (const d of declaration.declarations)
            if (d.id.type === "Identifier") names.push(d.id.name);
        } else if ("id" in declaration && declaration.id?.type === "Identifier") {
          names.push(declaration.id.name);
        }
      }
      continue;
    }
    onlyReexports = false;
  }
  return ok({ names, starFrom, onlyReexports });
}

/** A name a module declares at its top level, exported or not. */
export interface DeclaredName {
  readonly name: string;
  readonly line: number;
}

/**
 * The names a file declares at its top level: variables, functions and classes, exported or not. Re-exports
 * (`export { x } from`) declare nothing.
 */
export function declaredNames(file: SourceFile): Result<readonly DeclaredName[], GuardFailure> {
  const parsed = parseSource(file);
  if (!parsed.ok) return parsed;
  const out: DeclaredName[] = [];
  const declare = (node: Node | null | undefined): void => {
    if (node === null || node === undefined) return;
    if (node.type === "VariableDeclaration") {
      for (const d of node.declarations)
        if (d.id.type === "Identifier") out.push({ name: d.id.name, line: lineOfNode(d) });
    } else if (
      (node.type === "FunctionDeclaration" || node.type === "ClassDeclaration") &&
      node.id !== null &&
      node.id !== undefined
    ) {
      out.push({ name: node.id.name, line: lineOfNode(node) });
    }
  };
  for (const statement of parsed.value.program.body) {
    if (
      statement.type === "ExportNamedDeclaration" ||
      statement.type === "ExportDefaultDeclaration"
    )
      declare(statement.declaration);
    else declare(statement);
  }
  return ok(out);
}
