// A small legal registry for the tests: two row kinds, one state domain, two speakers. Written the way a
// package compiled with isolatedDeclarations writes one: the table as a const object, the export annotated.

import { type BaseIconId, defineIcons, type IconSet } from "@keel-kit/icons";
import { defineRegistry } from "../../src/index.ts";

export const icons: IconSet<BaseIconId> = defineIcons({});

export const table = {
  // oxlint-disable-next-line typescript/no-unnecessary-type-assertion -- isolatedDeclarations needs the written type
  icons: icons as IconSet<BaseIconId>,
  actions: {
    pin: {
      label: { data: "Pin" },
      inverseLabel: { data: "Unpin" },
      icon: "pin",
      inverseIcon: "unpin",
      tone: "accent",
      commit: "toggle",
      reversal: "inverse",
    },
    archive: {
      label: { data: "Archive" },
      icon: "archive",
      tone: "info",
      commit: "remove",
      reversal: "undo",
    },
    more: {
      label: { data: "More" },
      icon: "more",
      tone: "neutral",
      commit: "more",
      reversal: "retained",
    },
    discard: {
      label: { data: "Discard" },
      icon: "delete",
      tone: "danger",
      commit: "confirm",
      reversal: "none",
    },
  },
  rowKinds: {
    item: { leading: ["pin"], trailing: ["archive", "more"] },
    draft: { leading: [], trailing: ["discard", "more"] },
  },
  states: {
    job: {
      queued: { word: { data: "Queued" }, code: "QUE", tone: "neutral", activity: "none" },
      running: {
        word: { data: "Running" },
        code: "RUN",
        tone: "info",
        glyph: "refresh",
        activity: "spin",
      },
      failed: {
        word: { data: "Failed" },
        code: "ERR",
        tone: "danger",
        glyph: "error",
        activity: "none",
      },
    },
  },
  speakers: {
    person: { label: { data: "You" }, align: "end" },
    assistant: { label: { data: "Assistant" }, glyph: "star", align: "start" },
  },
} as const;

export const registry: typeof table = defineRegistry(table);

export type SampleRegistry = typeof registry;
