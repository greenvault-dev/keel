import { type Decision, joinAnswer } from "@keel-kit/agent-contract";
import { canSubmit, choose, goTo, newForm, OTHER, setOther, toDecision } from "@keel-kit/ask/form";
import {
  describeTool,
  type FormField,
  formFields,
  permissionChoices,
  submitDecision,
  type ToolDescription,
} from "@keel-kit/chat-state";
import type { DecisionOption, UiRegistry } from "@keel-kit/ui-contracts";
import { type ReactNode, useState } from "react";
import { data, inputLabel, useChat, word } from "./shared.ts";
import type { ChatUi, ChatUiOptions, RequestProps } from "./types.ts";

function heading(
  request: RequestProps["row"]["request"],
  description: ToolDescription | undefined,
) {
  return (
    description?.title ??
    (request.kind === "permission"
      ? word("unknownAction")
      : request.title
        ? data(request.title)
        : word("waiting"))
  );
}
/** What came of the request, unless its state says it already. */
function summary(
  { decision: d, byNewMode }: RequestProps["row"],
  description: ToolDescription | undefined,
) {
  if (!d) return undefined;
  if (byNewMode) return word(d.kind === "allow" ? "allowedByMode" : "deniedByMode");
  switch (d.kind) {
    case "answer":
      return data(
        Object.values(d.answers)
          .map((a) => joinAnswer(a.selected, a.other))
          .join(" · "),
      );
    case "allow":
      if (description?.plan !== undefined) return word("planAllowed");
      return word(d.scope === "once" ? "allowedOnce" : "allowedSession");
    case "submit":
      return data(d.content);
    case "deny":
      return word("denied");
    case "cancel":
      return undefined;
    default:
      throw Error("Unknown decision");
  }
}

export function createCard<R extends UiRegistry>({
  ui,
  content,
  toolFormats,
}: ChatUiOptions<R>): ChatUi<R>["RequestCard"] {
  const Facts = ({
    expanded,
    guarded,
    description,
    children,
  }: {
    expanded?: boolean;
    guarded?: boolean;
    description: ToolDescription;
    children?: ReactNode;
  }) => {
    const { Card, Code, Text, KeyValue } = ui;
    const [folded, toggle] = useState(true);
    const [closed, setClosed] = useState(true);
    const { plan } = description;
    const visible = description.uncertain || guarded;
    const input = inputLabel(description);
    const details = (
      <>
        {!visible && <KeyValue items={description.fields} />}
        <Card variant="plain" title={input} foldable folded={folded} onToggle={toggle}>
          <Code label={input} code={data(description.raw)} language="json" wrap />
        </Card>
        {children}
      </>
    );
    // A plan is shown whole, with anything else in its input below, so there are no details to open.
    if (plan !== undefined)
      return (
        <>
          <content.Markdown text={plan} streaming={false} />
          {description.parameters && <Text text={data(description.parameters)} />}
          {children}
        </>
      );
    return (
      <>
        {description.uncertain && <Text text={word("uncertain")} />}
        {visible ? (
          <KeyValue items={description.fields} />
        ) : (
          description.parameters && <Text text={data(description.parameters)} />
        )}
        {expanded === undefined ? (
          <Card
            variant="plain"
            title={word("details")}
            foldable
            folded={closed}
            onToggle={setClosed}
          >
            {details}
          </Card>
        ) : (
          expanded && details
        )}
      </>
    );
  };
  const Open = ({ store, row }: RequestProps) => {
    const { Decision: DecisionPanel } = ui;
    const { request } = row,
      qs = request.questions ?? [];
    const [expanded, expand] = useState(false);
    const [form, setForm] = useState(newForm),
      [feedback, setFeedback] = useState(""),
      [values, setValues] = useState<Record<string, string>>({}),
      [errors, setErrors] = useState<string[]>([]),
      [busy, setBusy] = useState(false),
      [failed, setFailed] = useState(false);
    // Suspended asks only accept an answer. Cancel is a session command.
    const choices = row.via === "ask" ? [] : permissionChoices(request);
    const options: DecisionOption[] = choices.map(({ id, label }) => ({
      id,
      label,
      role: id === "deny" ? "danger" : id === "allow_once" ? "primary" : "secondary",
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
          {q.options.map((o, i) => (
            <ui.Stack key={o.label} align="start" gap={0}>
              <ui.Checkbox
                label={data(o.label)}
                checked={selected.includes(i)}
                disabled={busy}
                onChange={() => select(i)}
              />
              {o.description && <ui.Text text={data(o.description)} />}
              {o.preview && <content.Markdown text={o.preview} streaming={false} />}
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

    const description = request.tool && describeTool(request.tool, toolFormats);
    if (description && description.plan === undefined)
      options.unshift({ id: "details", role: "secondary", label: word("details"), expanded });
    const note = choices.some((c) => c.id === "deny") && (
      <ui.Field
        kind="multiline"
        label={word("feedback")}
        disabled={busy}
        value={feedback}
        onChange={setFeedback}
      />
    );
    return (
      <DecisionPanel
        title={description?.phrasing?.permission ?? heading(request, description)}
        variant={request.kind === "permission" ? "approval" : "question"}
        options={options}
        state={busy ? "answering" : "pending"}
        onDecide={(id) => (id === "details" ? expand(!expanded) : decide(id))}
        body={
          <ui.Stack>
            {description?.phrasing?.permissionHint && (
              <ui.Text text={description.phrasing.permissionHint} />
            )}
            {request.risk && request.risk !== "ordinary" && <ui.Tag label={word(request.risk)} />}
            {description && (
              <Facts
                expanded={expanded}
                guarded={!!request.risk && request.risk !== "ordinary"}
                description={description}
              >
                {note}
              </Facts>
            )}
            {request.kind === "question" && question()}
            {fields &&
              (fields.ok ? fields.value.map(field) : <ui.Text text={word("unsupported")} />)}
            {!description && note}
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
    const description = card.request.tool && describeTool(card.request.tool, toolFormats);
    const result = summary(card, description);
    return (
      <ui.Card title={description?.phrasing?.outcome ?? heading(card.request, description)}>
        {description && (
          <Facts
            guarded={!!card.request.risk && card.request.risk !== "ordinary"}
            description={description}
          />
        )}
        <ui.Text
          text={word(
            card.state === "expired"
              ? "requestExpired"
              : card.state === "open"
                ? "readOnly"
                : card.decision?.kind === "cancel"
                  ? "cancelled"
                  : card.state,
          )}
        />
        {card.request.questions?.map((q) => (
          <ui.Text key={q.id} text={data(q.prompt)} />
        ))}
        {result && <ui.Text text={result} />}
        {card.decision?.kind === "deny" && card.decision.message && (
          <ui.Text text={data(card.decision.message)} />
        )}
      </ui.Card>
    );
  };
}
