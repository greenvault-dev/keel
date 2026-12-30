import type { DatabaseSync } from "node:sqlite";
import { vitestApi } from "@keel-kit/contract-kit/vitest";
import { describeBudgetStoreConformance } from "@keel-kit/model-budget/testing";
import { memoryDatabase } from "@keel-kit/sqlite-kit/testing/database";
import { afterAll } from "vitest";
import { sqliteBudgetStore } from "../src/limit.ts";
import { createRepository } from "../src/server-store.ts";

const connections: DatabaseSync[] = [];
afterAll(() => {
  for (const connection of connections) connection.close();
});
describeBudgetStoreConformance(() => {
  let time = 1000;
  const now = () => time;
  const db = memoryDatabase([]);
  connections.push(db);
  createRepository(db, "author");
  return {
    store: sqliteBudgetStore(db, { now }),
    now,
    advance(ms) {
      time += ms;
    },
  };
}, vitestApi);
