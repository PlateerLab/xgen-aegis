/**
 * The only host-specific part. An adapter reads the host, turns what it read into the governance graph, lists the host's
 * screens and performs approved calls. Everything else works from what the adapter returns.
 */

import type { Action, Proposal } from './actions.ts';
import type { Snapshot } from './graph.ts';
import type { ListOptions } from './lists.ts';
import type { RawRead } from './provenance.ts';
import type { Screen } from './screens.ts';

export interface HostAdapter {
  /** Read every source once (the same APIs the host's own screens call). */
  read(): Promise<RawRead>;
  /** Turn a raw read into items and links. Must be pure: same read, same graph. */
  toGraph(raw: RawRead): Snapshot;
  /** Display names of item types in the host's language (optional). */
  labels?: Record<string, string>;
  /** The host's screens, e.g. from its screen contracts. */
  screens(): Promise<Screen[]>;
  /**
   * Perform one host call after approval. `input` is what the person gave; the adapter builds the host request body from it
   * (it knows the host API, e.g. by `action.operation`). Optional: without it the console only proposes.
   */
  call?(method: string, path: string, input: unknown, action: Action): Promise<unknown>;
  /**
   * Mock mode: show what an approved proposal would change, without calling the host. Return the graph after the change
   * (e.g. the item's prop set to the input). Optional: without it a simulated proposal is only recorded.
   */
  simulate?(p: Proposal, snapshot: Snapshot): Snapshot;
  /**
   * Read one host API (GET only). With it the console also reads the list of every screen the adapter does not cover, so no screen
   * is left empty (see lists.ts for what is kept). Optional.
   */
  get?(path: string): Promise<unknown>;
  /** How screen lists are kept (rows per list, value masking, row titles). */
  lists?: ListOptions;
}
