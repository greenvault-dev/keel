import { encodeBase64url } from "@keel-kit/base";
import { launchPdfRenderer, type PdfRenderer } from "@keel-kit/browser/pdf";
import { DocumentFailures, planExport } from "@keel-kit/documents";
import { writeDocx, writeXlsx } from "@keel-kit/documents/office";
import { err, ok } from "@keel-kit/result";
import { authorNoteId } from "./fixture.ts";
import type { ExampleRequest } from "./protocol.ts";
import { invalid, type Repository, unavailable } from "./server-store.ts";
import { linkedForExport } from "./trace-server.ts";

type LoadPrint = () => Promise<typeof import("./print.tsx")>;

/** Re-read the same version under the host's scope. A request never supplies markup or cells. */
export function exportFiles(repo: Repository, loadPrint: LoadPrint) {
  let printer: Promise<PdfRenderer> | undefined;
  async function handle(request: Extract<ExampleRequest, { op: "exportPolicy" | "file" }>) {
    const state = repo.current(request.documentId);
    if (!state) return unavailable();
    if (!request.revisionId && state.generation !== request.generation)
      return err(DocumentFailures.make("conflict", "The draft changed. Preview it again."));
    const policy = {
      linked: linkedForExport(repo, state, request.revisionId),
      privateBlocks: state.id === "shift" ? [authorNoteId] : [],
    };
    if (request.op === "exportPolicy") return ok(policy);
    try {
      const plan = planExport(state, request, policy);
      const { content } = plan;
      if (!plan.formats.includes(request.format)) return invalid();
      if (request.format !== "pdf") {
        if (plan.officeIssue || plan.invalidCells.length) return invalid();
        if (content.kind === "workbook") return ok(encodeBase64url(writeXlsx(content.book)));
        if (content.kind === "document") return ok(encodeBase64url(writeDocx(content.report)));
        return invalid();
      }
      const { printLayout, printMarkup } = await loadPrint();
      const input = printMarkup(plan, request.locale);
      // Example limits bound memory and waiting time on a single local machine.
      printer ??= launchPdfRenderer({
        launch: { env: {}, channel: "chromium" },
        maxConcurrent: 1,
        maxQueued: 3,
        closeTimeoutMs: 3000,
        prepareLayout: printLayout,
      });
      const result = await (await printer).pdf({
        ...input,
        paper: "css",
        locale: request.locale,
        timeZone: "UTC",
        timeoutMs: 30_000,
        maxBytes: 8 * 1024 * 1024,
      });
      if (
        !result.ok ||
        result.value.blockedRequests ||
        (content.kind === "slides" && result.value.pages !== content.slides.length)
      )
        return unavailable();
      return ok(encodeBase64url(result.value.pdf));
    } catch {
      return unavailable();
    }
  }
  return {
    handle,
    async close() {
      await (await printer)?.close();
    },
  };
}
