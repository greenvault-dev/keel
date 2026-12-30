import type { Decision } from "@keel-kit/agent-contract";
import { canSubmit, choose, goTo, newForm, OTHER, setOther, toDecision } from "@keel-kit/ask/form";
import {
  describeTool,
  type FormField,
  formFields,
  permissionChoices,
  submitDecision,
  type ToolDescription,
  type ToolFact,
} from "@keel-kit/chat-state";
import type { DecisionOption, UiRegistry } from "@keel-kit/ui-contracts";
import { type ReactNode, useState } from "react";
import { createFacts, hasFacts } from "./facts.tsx";
import { data, useChat, useOutcomeLine, word } from "./shared.ts";
import type { ChatUi, ChatUiOptions, RequestProps } from "./types.ts";

function heading(
  request: RequestProps["row"]["request"],
  description: ToolDescription | undefined,
) {
  return (
    description?.question ??
    (request.kind === "permission"
      ? word("unknownAction")
      : request.title
        ? data(request.title)
        : word("waiting"))
  );
}
const none: readonly ToolFact[] = [];
const noFacts = () => none;
/** The order of the answers. The one that is filled stands last. */
const ORDER = ["cancel", "deny", "allow_session", "allow_once"];

export function createCard<R extends UiRegistry>(o: ChatUiOptions<R>): ChatUi<R>["RequestCard"] {
  const { ui, content, toolFormats, useRequestFacts = noFacts } = o;
  const Facts = createFacts(o);
  const Open = ({ store, row }: RequestProps) => {
    const { Decision: DecisionPanel } = ui;
    const { request } = row,
      qs = request.questions ?? [];
    const [form, setForm] = useState(newForm),
      /** Undefined until the person wants to give a reason. */
      [feedback, setFeedback] = useState<string>(),
      [values, setValues] = useState<Record<string, string>>({}),
      [errors, setErrors] = useState<string[]>([]),
      [busy, setBusy] = useState(false),
      [failed, setFailed] = useState(false);
    // Suspended asks only accept an answer. Cancel is a session command.
    const choices = (row.via === "ask" ? [] : permissionChoices(request)).toSorted(
      (a, b) => ORDER.indexOf(a.id) - ORDER.indexOf(b.id),
    );
    const options: DecisionOption[] = choices.map(({ id, label }) => ({
      id,
      label,
      role: id === "allow_once" ? "primary" : "secondary",
    }));
    const q = qs[form.page],
      ready = request.kind === "question" && canSubmit(form, qs);
    const fields = request.kind === "form" ? formFields(request.schema ?? null) : undefined;
    if (fields?.ok) options.push({ id: "submit", role: "primary", label: word("submit") });
    if (ready) options.push({ id: "answer", role: "primary", label: word("answer") });
    async function dispatch(d: Decision) {
      setBusy(true);
      setFailed(false);
      const r =
        row.via === "ask"
          ? d.kind === "answer"
            ? await store.answerAsk(row.key, d)
            : undefined
          : await store.respond(row.key, d);
      if (!r?.ok || r.value.status !== "ok") {
        setFailed(true);
        setBusy(false);
      }
    }
    function decide(id: string) {
      if (busy) return;
      if (id === "answer" && ready) {
        void dispatch(toDecision(form, qs));
        return;
      }
      if (id === "submit" && fields?.ok) {
        const parsed: Record<string, string | boolean | number> = Object.fromEntries(
          fields.value.flatMap((f): [string, string | boolean | number][] => {
            const v = Object.hasOwn(values, f.key) ? values[f.key] : undefined;
            if (!v || (f.kind === "number" && !v.trim())) return [];
            return [
              [
                f.key,
                f.kind === "number"
                  ? Number(v)
                  : f.kind === "boolean"
                    ? v === "yes"
                    : f.kind === "choice"
                      ? (f.choices?.[Number(v)] ?? "")
                      : v,
              ],
            ];
          }),
        );
        const d = submitDecision(fields.value, parsed);
        if (d.ok) void dispatch(d.value);
        else setErrors(d.error.fields);
        return;
      }
      const choice = choices.find((c) => c.id === id);
      if (choice) void dispatch(choice.decision(feedback));
    }
    function field(f: FormField) {
      const props = {
        label: f.title,
        disabled: busy,
        value: Object.hasOwn(values, f.key) ? (values[f.key] ?? "") : "",
        onChange: (v: string) => {
          setValues({ ...values, [f.key]: v });
          setErrors(errors.filter((k) => k !== f.key));
        },
        ...(errors.includes(f.key) ? { error: word("invalid") } : {}),
      };
      return f.kind === "boolean" || f.kind === "choice" ? (
        <ui.Field
          key={f.key}
          {...props}
          kind="select"
          options={[
            { value: "", label: word("choose") },
            ...(f.kind === "boolean"
              ? [
                  { value: "yes", label: word("yes") },
                  { value: "no", label: word("no") },
                ]
              : (f.choices ?? []).map((v, i) => ({ value: String(i), label: data(v) }))),
          ]}
        />
      ) : (
        <ui.Field key={f.key} {...props} kind={f.kind === "multiline" ? "multiline" : "text"} />
      );
    }
    function question(): ReactNode {
      if (!q) return null;
      const selected = Object.hasOwn(form.selections, q.id) ? (form.selections[q.id] ?? []) : [];
      const select = (i: number) => setForm(choose(form, qs, q.id, i));
      const page = (i: number) => setForm(goTo(form, i, qs.length));
      return (
        <ui.Stack key={q.id} align="start">
          {q.header && <ui.Text text={data(q.header)} />}
          <ui.Text text={data(q.prompt)} />
          {q.options.map((option, i) => (
            <ui.Stack key={option.label} align="start" gap={0}>
              <ui.Checkbox
                label={data(option.label)}
                checked={selected.includes(i)}
                disabled={busy}
                onChange={() => select(i)}
              />
              {option.description && <ui.Text text={data(option.description)} />}
              {option.preview && <content.Markdown text={option.preview} streaming={false} />}
            </ui.Stack>
          ))}
          {q.allowOther && (
            <ui.Checkbox
              label={word("own")}
              checked={selected.includes(OTHER)}
              disabled={busy}
              onChange={() => select(OTHER)}
            />
          )}
          {selected.includes(OTHER) && (
            <ui.Field
              label={word("own")}
              disabled={busy}
              value={Object.hasOwn(form.other, q.id) ? (form.other[q.id] ?? "") : ""}
              onChange={(v) => setForm(setOther(form, q.id, v))}
            />
          )}
          {qs.length > 1 && (
            <ui.Inline wrap>
              <ui.Button
                label={word("previous")}
                disabled={busy || form.page === 0}
                onPress={() => page(form.page - 1)}
              />
              <ui.Text text={data([form.page + 1, qs.length].join(" / "))} />
              <ui.Button
                label={word("next")}
                disabled={busy || form.page + 1 === qs.length}
                onPress={() => page(form.page + 1)}
              />
            </ui.Inline>
          )}
        </ui.Stack>
      );
    }

    const now = useRequestFacts(request, store.getState().key);
    const told = request.tool && describeTool(request.tool, toolFormats);
    const description = told && { ...told, facts: [...told.facts, ...now] };
    // A plan is there to be decided on, so it needs no warning, and it says itself what it does.
    const guarded =
      !!request.risk && request.risk !== "ordinary" && description?.plan === undefined;
    return (
      <DecisionPanel
        title={heading(request, description)}
        variant={request.kind === "permission" ? "approval" : "question"}
        options={options}
        state={busy ? "answering" : "pending"}
        onDecide={decide}
        body={
          <ui.Stack>
            {description?.phrasing?.permissionHint && (
              <ui.Text text={description.phrasing.permissionHint} />
            )}
            {request.risk === "guarded" && <ui.Tag tone="warning" label={word("guarded")} />}
            {description?.uncertain && <ui.Text text={word("uncertain")} />}
            {description?.plan !== undefined && (
              <content.Markdown text={description.plan} streaming={false} />
            )}
            {description && (guarded || hasFacts(description)) && (
              <Facts
                description={description}
                whole={guarded || now.length > 0 || description.uncertain}
                named={guarded}
              />
            )}
            {request.kind === "question" && question()}
            {fields &&
              (fields.ok ? fields.value.map(field) : <ui.Text text={word("unsupported")} />)}
            {!choices.some((c) => c.id === "deny") ? null : feedback === undefined ? (
              <ui.Inline>
                <ui.Button
                  variant="link"
                  size="sm"
                  label={word("addReason")}
                  disabled={busy}
                  onPress={() => setFeedback("")}
                />
              </ui.Inline>
            ) : (
              <ui.Field
                size="sm"
                label={word("feedback")}
                labelHidden
                placeholder={word("feedback")}
                focusOnMount
                disabled={busy}
                value={feedback}
                onChange={setFeedback}
                onSubmit={() => decide("deny")}
              />
            )}
            {(failed || row.refusal) && !busy && (
              <ui.Notice
                placement="inline"
                tone="danger"
                message={row.refusal ?? word("refused")}
              />
            )}
          </ui.Stack>
        }
      />
    );
  };
  /** A question that is over is one line. Opened, it shows what was asked. */
  const Closed = ({ row }: Pick<RequestProps, "row">) => {
    const { request, outcome = { word: word("readOnly") } } = row;
    const { Card } = ui;
    const line = useOutcomeLine();
    const [folded, fold] = useState(true);
    const description = request.tool && describeTool(request.tool, toolFormats);
    const [first, ...others] = request.questions ?? [];
    const name = description
      ? description.plan === undefined
        ? description.title
        : description.done
      : first && !request.title
        ? data(first.prompt)
        : heading(request, description);
    const asked = request.title ? (request.questions ?? []) : others;
    const foldable = description
      ? description.plan !== undefined || hasFacts(description)
      : asked.length > 0;
    return (
      <Card
        variant="plain"
        title={line(outcome, name)}
        {...(outcome.reason && { subtitle: outcome.reason })}
        {...(foldable && { foldable, folded, onToggle: fold })}
      >
        {description?.plan !== undefined && (
          <content.Markdown text={description.plan} streaming={false} />
        )}
        {description && hasFacts(description) && <Facts whole description={description} />}
        {asked.map((q) => (
          <ui.Text key={q.id} text={data(q.prompt)} />
        ))}
      </Card>
    );
  };
  return function RequestCard({ store, row }) {
    const state = useChat(store);
    const current = state.rows.find(
      (r) => r.kind === "request" && r.key === row.key && r.via === row.via,
    );
    const card = current?.kind === "request" ? current : row;
    if (card.state === "open" && state.mode === "live")
      return (
        <Open key={JSON.stringify([state.key, card.via, card.key])} row={card} store={store} />
      );
    return <Closed row={card} />;
  };
}
