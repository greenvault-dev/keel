import {
  type Contract,
  defineContract,
  type RunOptions,
  runContract,
  type VitestApi,
} from "@keel-kit/contract-kit";
import type { Page } from "playwright-core";
export type PageSubject = Pick<
  Page,
  "setContent" | "title" | "url" | "close" | "isClosed" | "textContent"
>;
export const pageContract: Contract<PageSubject> = defineContract<PageSubject>("page", [
  {
    name: "replacing content updates title and text without navigating",
    async run(page, ctx) {
      ctx.onCleanup(() => page.close());
      const url = page.url();
      await page.setContent("<title>First</title><p>one</p>");
      ctx.equal(await page.title(), "First");
      ctx.equal(await page.textContent("p"), "one");
      await page.setContent("<p>two</p>");
      ctx.equal(await page.title(), "");
      ctx.equal(await page.textContent("p"), "two");
      ctx.equal(page.url(), url);
    },
  },
  {
    name: "closing twice leaves the page closed",
    async run(page, ctx) {
      ctx.equal(page.isClosed(), false);
      await page.close();
      await page.close();
      ctx.equal(page.isClosed(), true);
    },
  },
]);
export function describePageConformance(
  make: () => PageSubject | Promise<PageSubject>,
  api: VitestApi,
  o?: RunOptions,
): void {
  runContract(pageContract, make, api, o);
}
