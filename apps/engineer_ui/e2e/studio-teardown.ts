import { rm } from "node:fs/promises";
import { fixtureRoot } from "./studio-fixture";

export default async function teardown() {
  await rm(fixtureRoot, { recursive: true, force: true });
}
