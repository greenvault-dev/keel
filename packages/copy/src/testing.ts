// The contracts of copy: the catalog contract every namespace runs, and the seam contracts of the
// LocaleStore and the Formatter. The fakes live in ./testing/<seam>.
import { type RunOptions, runContract, type TestApi } from "@keel-kit/contract-kit";
import { type CatalogSubject, catalogContract } from "./contracts/catalog.ts";
import { type FormatterFactory, formatterContract } from "./contracts/formatter.ts";
import { localeStoreContract } from "./contracts/locale-store.ts";
import type { LocaleStore } from "./locale.ts";

export { type CatalogSubject, catalogContract } from "./contracts/catalog.ts";
export { type FormatterFactory, formatterContract } from "./contracts/formatter.ts";
export { localeStoreContract } from "./contracts/locale-store.ts";

type Make<S> = () => S | Promise<S>;

/** Runs the catalog contract over namespaces and the packs registered for them. */
export const describeCatalogConformance = (
  make: Make<CatalogSubject>,
  api: TestApi,
  o?: RunOptions,
): void => runContract(catalogContract, make, api, o);

/** Runs the LocaleStore contract; `make` returns an empty store. */
export const describeLocaleStoreConformance = (
  make: Make<LocaleStore>,
  api: TestApi,
  o?: RunOptions,
): void => runContract(localeStoreContract, make, api, o);

/** Runs the Formatter contract; `make` returns a factory of formatters on a fixed clock. */
export const describeFormatterConformance = (
  make: Make<FormatterFactory>,
  api: TestApi,
  o?: RunOptions,
): void => runContract(formatterContract, make, api, o);
