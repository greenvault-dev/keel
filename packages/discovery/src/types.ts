import type { CatalogueJson } from "@keel-kit/ui-contracts/catalogue";

export interface EntryPoint {
  readonly path: string;
  readonly platform: string;
  readonly symbols: readonly string[];
  readonly types: readonly string[];
}
export interface PackageEntry {
  readonly name: string;
  readonly packageName: string;
  readonly purpose: string;
  /** What someone would use it for, in plain words; null for what no application installs. */
  readonly use: string | null;
  /** Other words people search with. */
  readonly words: readonly string[];
  readonly domain: string;
  readonly layer: string;
  readonly wave: number;
  readonly dependsOn: readonly string[];
  readonly dependencies: readonly {
    name: string;
    optional?: boolean;
    only?: string;
    dev?: boolean;
  }[];
  readonly readme: string;
  readonly exports: readonly EntryPoint[];
  readonly version: string | null;
  readonly home: string;
  readonly distribution: "package" | "tool" | "design" | "native" | "external";
  readonly node: string | null;
  readonly peers: Readonly<Record<string, string>>;
  readonly optionalPeers: readonly string[];
}
export interface Example {
  readonly package: string;
  readonly language: string;
  readonly code: string;
}
export interface Reference {
  readonly schemaVersion: 1;
  readonly packages: readonly PackageEntry[];
  readonly components: CatalogueJson["primitives"];
  /** Other words people search a component with, by component id. */
  readonly componentWords: Readonly<Record<string, readonly string[]>>;
  readonly catalogue: Omit<CatalogueJson, "primitives">;
  readonly specimens: Readonly<
    Record<string, { readonly props: unknown; readonly how: string | null }>
  >;
  readonly examples: readonly Example[];
}
export interface SearchHit {
  readonly kind: "package" | "component" | "example";
  readonly name: string;
  readonly summary: string;
}
