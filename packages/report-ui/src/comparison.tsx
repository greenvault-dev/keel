/* oxlint-disable unicorn/consistent-function-scoping -- the parts draw with the binding's primitives, and the rule does not see a use in a tag name */
import { jsonEqual } from "@keel-kit/base";
import type { Label } from "@keel-kit/copy";
import { useLabel } from "@keel-kit/copy/react";
import { presentationOf, type Report, type ReportView, workbookTable } from "@keel-kit/documents";
import type { PrimitiveComponents, UiRegistry } from "@keel-kit/ui-contracts";
import { type ReactElement, type ReactNode, useMemo, useState } from "react";
import { word } from "./copy.ts";
import type { ReportAdapters, ReportEditorProps, ReportMark } from "./index.ts";
import { filtered, sections } from "./projection.ts";
import { differences } from "./report.ts";
import { Flush } from "./spot.tsx";
import { changedPart, mergeReports } from "./versions.ts";

export interface ComparisonProps {
  before: Report;
  after: Report;
  beforeLabel?: Label;
  afterLabel?: Label;
  /** Show the two versions next to each other, or one under the other where they do not fit. Without it one
   * text shows both. */
  sideBySide?: boolean;
}
export interface RenditionProps {
  report: Report;
  title: Label;
  view: ReportView;
  onView: (v: ReportView) => void;
}
interface SideProps {
  /** The earlier version, whose own words are gone. */
  gone?: boolean;
  report: Report;
  other: Report;
  shown: Report;
  label: Label;
}
const NONE: never[] = [];
/** A table with more rows than this gets a field to find some of them. */
const MANY_ROWS = 10;

/** What changed between two versions of a report, and a report as its readers get it. */
export function comparison<R extends UiRegistry>(
  ui: PrimitiveComponents<R, ReactNode>,
  { Editor, Preview, ids, WorkbookComparison, PresentationComparison }: ReportAdapters,
): {
  Comparison: (props: ComparisonProps) => ReactElement;
  Rendition: (props: RenditionProps) => ReactElement;
} {
  // A part of a comparison is there to be read. Copy stays on right-click, without a button per part.
  const Menu: NonNullable<ReportEditorProps["Menu"]> = (props) => (
    <ui.Menu {...props} more="none" />
  );
  const Snapshot = ({
    report,
    label,
    marks,
  }: {
    report: Report;
    label: Label;
    marks: readonly ReportMark[];
  }) => (
    <Editor
      Menu={Menu}
      label={label}
      value={report}
      marks={marks}
      readOnly
      anchors={NONE}
      nextId={() => ids.next()}
      onChange={() => {}}
      onConflict={() => {}}
      onSelection={() => {}}
    />
  );
  /** Words of ours start where the text of the report does. */
  function Edge({ children }: { children: ReactNode }) {
    return (
      <ui.Inset space={0} inline={3}>
        {children}
      </ui.Inset>
    );
  }
  function Side({ gone = false, report, other, shown, label }: SideProps) {
    const marks = useMemo(
      () =>
        differences(other, report).map(
          (range, i): ReportMark => ({
            id: "differs-" + i,
            kind: "change",
            range,
            label: word(gone ? "removed" : "added"),
            ...(gone ? { replacement: "" } : { replaced: "" }),
          }),
        ),
      [other, report, gone],
    );
    return (
      <ui.Stack gap={0}>
        <Edge>
          <ui.Text role="headline" text={label} />
          {!shown.blocks.length && <ui.Text text={word("empty")} />}
        </Edge>
        {shown.blocks.length > 0 && <Snapshot report={shown} label={label} marks={marks} />}
      </ui.Stack>
    );
  }
  function Comparison(props: ComparisonProps) {
    if (PresentationComparison && presentationOf(props.before) && presentationOf(props.after))
      return <PresentationComparison {...props} />;
    if (WorkbookComparison && workbookTable(props.before) && workbookTable(props.after))
      return <WorkbookComparison {...props} />;
    return <ReportComparison {...props} />;
  }
  function ReportComparison({
    before,
    after,
    sideBySide = false,
    beforeLabel = word("before"),
    afterLabel = word("after"),
  }: ComparisonProps) {
    const { text } = useLabel();
    const [whole, unfold] = useState(false);
    const merged = useMemo(() => mergeReports(before, after), [before, after]);
    const folded = !jsonEqual(merged.whole, merged.changes);
    if (!merged.changes.blocks.length) return <ui.Text text={word("same")} />;
    const names = { before: text(beforeLabel), after: text(afterLabel) };
    const shown = (version: Report) => (whole ? version : changedPart(version, merged));
    // The whole report is another text, not an edit of this one, so it gets an editor of its own.
    const key = String(whole);
    return (
      <Flush>
        <ui.Stack gap={2}>
          <Edge>
            <ui.Text
              role="footnote"
              text={merged.formatting ? word("formatOnly") : word("legend", names)}
            />
          </Edge>
          {sideBySide ? (
            <ui.Grid key={key} columns="fit" minColumn={280}>
              <Side gone report={before} other={after} shown={shown(before)} label={beforeLabel} />
              <Side report={after} other={before} shown={shown(after)} label={afterLabel} />
            </ui.Grid>
          ) : (
            <Snapshot
              key={key}
              report={whole ? merged.whole : merged.changes}
              label={word("changes")}
              marks={merged.marks}
            />
          )}
          {folded && (
            <Edge>
              <ui.Button
                variant="link"
                size="sm"
                label={word(whole ? "onlyChanges" : "wholeReport")}
                onPress={() => unfold(!whole)}
              />
            </Edge>
          )}
        </ui.Stack>
      </Flush>
    );
  }
  function Rendition({ report, title, view, onView }: RenditionProps) {
    const { Stack } = ui;
    const [failed, fail] = useState(false);
    const long = report.blocks.some((b) => b.kind === "table" && b.rows.length - 1 > MANY_ROWS);
    const filter = long ? (view.filter ?? "") : "";
    const update = (s: string) => onView({ ...view, filter: s });
    const content = sections(report, filter);
    return (
      <Stack gap={2}>
        {long && (
          <Edge>
            <ui.Field
              kind="text"
              size="sm"
              labelHidden
              label={word("filter")}
              placeholder={word("filter")}
              value={filter}
              onInput={update}
              onChange={update}
            />
          </Edge>
        )}
        {failed ? (
          <>
            <ui.Notice
              placement="page"
              tone="warning"
              message={word("previewError")}
              action={{ label: word("retry"), onPress: () => fail(false) }}
            />
            <Snapshot report={filtered(report, filter)} label={title} marks={NONE} />
          </>
        ) : (
          <Preview title={title} sections={content} onError={() => fail(true)} />
        )}
      </Stack>
    );
  }
  return { Comparison, Rendition };
}
