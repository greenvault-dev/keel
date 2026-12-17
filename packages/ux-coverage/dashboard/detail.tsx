import { type JSX, useEffect, useState } from "react";
import type { Action, CoverageRow, Entry, Finding } from "../src/index.ts";
import { label, ui } from "./registry.ts";

const labels = {
  review: "Review",
  assign: "Assignment",
  change: "Change",
  resolve: "Resolution",
  finding: "Finding",
  recheck: "Recheck",
} satisfies Record<Action["kind"], string>;

export function findingTitle(f: Finding): string {
  return f.conflict
    ? "Conflicting rechecks · Open finding"
    : f.open
      ? "Open finding"
      : "Fixed finding";
}

export function Evidence({ value }: { value: string }): JSX.Element {
  return /^https:\/\//i.test(value) ? (
    <ui.Link target="external" href={value} label={label(value)} />
  ) : (
    <ui.Text role="mono" text={label(value)} />
  );
}

type Visit = (id: string) => void;
function RecordLink({ id, name, visit }: { id: string; name: string; visit: Visit }) {
  return (
    <ui.Button
      variant="tinted"
      size="sm"
      label={label(name + " · " + id.slice(0, 8))}
      onPress={() => visit(id)}
    />
  );
}

function RecordNote({ entry, visit }: { entry: Entry; visit: Visit }) {
  const { action: a, at, id } = entry;
  return (
    <ui.Stack gap={3}>
      <ui.Text role="label" text={label(a.reviewer + " · " + at)} />
      {"build" in a && (
        <ui.Inline wrap>
          <ui.Text role="headline" text={label("Build " + a.build)} />
          {a.kind === "review" && (
            <ui.StatusMark state={{ domain: "coverage", value: a.outcome }} showWord />
          )}
        </ui.Inline>
      )}
      <ui.Text text={label(a.summary)} />
      {a.kind === "review" && (
        <>
          {a.taskResult && <ui.Text text={label("Task · " + a.taskResult)} />}
          <ui.Text text={label("Runtime · " + a.runtime)} />
          <ui.Text text={label("Screens seen · " + (a.screens.join(", ") || "None"))} />
          {a.friction?.map((value, i) => (
            <ui.Text key={i} text={label("Friction · " + value)} />
          ))}
          {a.comparisons?.map((value, i) => (
            <ui.Text key={i} text={label("Comparison · " + value)} />
          ))}
          {!!a.evidence?.length && <ui.Text role="headline" text={label("Evidence")} />}
          {a.evidence?.map((value, i) => (
            <Evidence key={i} value={value} />
          ))}
        </>
      )}
      {a.kind === "recheck" && <ui.Text text={label("Finding · " + a.outcome)} />}
      {"issue" in a && a.issue && <Evidence value={a.issue} />}
      <ui.Field label={label("Record ID")} readOnly value={id} />
      <ui.Inline wrap>
        {a.kind === "recheck" && (
          <RecordLink id={a.finding} name="Original finding" visit={visit} />
        )}
        {"review" in a && <RecordLink id={a.review} name="Review" visit={visit} />}
        {a.kind === "resolve" && <RecordLink id={a.keep} name="Kept" visit={visit} />}
        {"replaces" in a &&
          a.replaces?.map((ref) => <RecordLink key={ref} id={ref} name="Replaces" visit={visit} />)}
      </ui.Inline>
    </ui.Stack>
  );
}

export function Detail({ row }: { row: CoverageRow }): JSX.Element {
  const { variant: v } = row;
  const [trail, setTrail] = useState<string[]>([]);
  const [remember, source] = ui.useAnchor();
  useEffect(() => () => remember(null), [remember]);
  function visit(id: string) {
    // Row forwards its anchor to the list item. Restore focus to the actual invoking control.
    if (!trail.length)
      remember(document.activeElement instanceof HTMLElement ? document.activeElement : null);
    setTrail((current) => [...current, id]);
  }
  function close() {
    setTrail([]);
  }
  const entry = row.history.find((e) => e.id === trail.at(-1));
  const current = new Set([...row.heads, ...row.findings.flatMap((f) => f.heads)]);
  return (
    <ui.Inset space={4}>
      <ui.Stack gap={4}>
        <ui.Inline wrap>
          <ui.Text
            role="label"
            text={label(v.journey + " · " + (v.retired ? "Retired" : "Current"))}
          />
          <ui.StatusMark state={{ domain: "coverage", value: row.state }} showWord />
        </ui.Inline>
        <ui.Text role="title2" level={2} text={label(row.goal)} />
        <ui.Text
          role="callout"
          text={label(v.role + " · " + v.device + " · " + v.screens.join(" → "))}
        />
        <ui.Text role="mono" text={label(v.id)} />
        {row.conflict && (
          <ui.Card variant="attention" title={label("Conflicting reviews")}>
            <ui.Inline wrap>
              {row.reviewHeads.map((id) => (
                <RecordLink key={id} id={id} name="Current review" visit={visit} />
              ))}
            </ui.Inline>
          </ui.Card>
        )}
        {row.findings.map((f) => (
          <ui.Card
            key={f.id}
            variant={f.open ? "attention" : "plain"}
            title={label(findingTitle(f))}
          >
            <ui.Text text={label(f.summary)} />
            <ui.Inline wrap>
              <RecordLink id={f.id} name="Finding" visit={visit} />
              {f.heads
                .filter((id) => id !== f.id)
                .map((id) => (
                  <RecordLink key={id} id={id} name="Current recheck" visit={visit} />
                ))}
            </ui.Inline>
            {f.issues.map((value) => (
              <Evidence key={value} value={value} />
            ))}
          </ui.Card>
        ))}
        <ui.Divider />
        <ui.Text role="title3" level={3} text={label("Review history")} />
        {row.history.length ? (
          <ui.List label={label("Records")}>
            {row.history.toReversed().map(({ action: a, id, at }) => {
              const meta = [
                current.has(id) && "Current",
                a.reviewer,
                at.slice(0, 10),
                id.slice(0, 8),
              ];
              const title = [
                labels[a.kind],
                "build" in a && "Build " + a.build,
                "outcome" in a && a.outcome,
              ];
              return (
                <ui.Row
                  key={id}
                  kind="entry"
                  title={label(title.filter(Boolean).join(" · "))}
                  facts={[{ type: "text", text: label(meta.filter(Boolean).join(" · ")) }]}
                  trail={{ type: "chevron" }}
                  onOpen={() => visit(id)}
                />
              );
            })}
          </ui.List>
        ) : (
          <ui.Text text={label("No review yet.")} />
        )}
        {!!v.watch?.length && (
          <ui.Text role="footnote" text={label("Watched paths · " + v.watch.join(", "))} />
        )}
      </ui.Stack>
      <ui.Sheet
        kind="modal"
        title={label(entry ? labels[entry.action.kind] : "Record")}
        source={source}
        initialFocus="content"
        open={!!entry}
        onDismiss={close}
      >
        <ui.Stack gap={4}>
          {entry && <RecordNote entry={entry} visit={visit} />}
          <ui.Inline wrap>
            <ui.Button label={label("Done")} onPress={close} />
            {trail.length > 1 && (
              <ui.Button
                variant="quiet"
                label={label("Previous record")}
                onPress={() => setTrail(trail.slice(0, -1))}
              />
            )}
          </ui.Inline>
        </ui.Stack>
      </ui.Sheet>
    </ui.Inset>
  );
}
