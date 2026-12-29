/**
 * The route worker (`LapPlanner`): plans batches of a lap's legs, of the
 * quest reach's rooms, and a route read that takes long, over its own copy
 * of the realm, read from the file main loaded it from, with the tuning main
 * sent, so not one leg holds the thread that reads every socket. Keeps the
 * last few realms it read (`world.routeWorkerRealms`).
 */
import { parentPort } from 'node:worker_threads';

import { setTuning, tuning } from '../app/tuning';
import { keptByParts } from '../../shared/keptByParts';
import { errorMessage } from '../../shared/values';
import type { TuningConfig } from '../../shared/internal';
import { planLapLegs, type LapLegsAnswer, type LapLegsAsk } from './lapLegs';
import { planReachLegs, type ReachLegsAnswer, type ReachLegsAsk } from './reachLegs';
import { planRouteRead, type RouteReadAnswer, type RouteReadAsk } from './routeRead';
import { weighArrival, type ArrivalAsk } from './arrivalRead';
import type { RoomOnTheWay } from '../../shared/arrival';
import { WorldGraph } from './WorldGraph';

/** What one batch plans: a lap's legs, the quest reach's rooms, one route read, or a walk's rooms weighed. */
export type RouteJob =
  | { kind: 'lap'; ask: LapLegsAsk }
  | { kind: 'reach'; ask: ReachLegsAsk }
  | { kind: 'read'; ask: RouteReadAsk }
  | { kind: 'arrival'; ask: ArrivalAsk };

/** One batch to plan. */
export type LapWork = { id: number; file: string; tuning: TuningConfig } & RouteJob;

/** One batch's answer, tagged with the kind of job it answers. */
export type RouteAnswer =
  | { kind: 'lap'; answer: LapLegsAnswer }
  | { kind: 'reach'; answer: ReachLegsAnswer }
  | { kind: 'read'; answer: RouteReadAnswer }
  | { kind: 'arrival'; answer: RoomOnTheWay[] };

/** What comes back for one batch. */
export type LapWorkDone = ({ id: number } & RouteAnswer) | { id: number; error: string };

/**
 * The realm read from a file, the last few kept. Characters on two realms ask
 * by turns, and a worker that held one realm read a whole one at every turn:
 * on the hosted client about 15,000 reads in ten hours, nearly half of all the
 * CPU it used (2026-12-29).
 */
const realmOf = keptByParts(
  () => Math.max(1, tuning().world.routeWorkerRealms),
  (file: string) => WorldGraph.load(file)
);

function answerOf(graph: WorldGraph, job: RouteJob): RouteAnswer {
  switch (job.kind) {
    case 'lap':
      return { kind: 'lap', answer: planLapLegs(graph, job.ask) };
    case 'reach':
      return { kind: 'reach', answer: planReachLegs(graph, job.ask) };
    case 'read':
      return { kind: 'read', answer: planRouteRead(graph, job.ask) };
    case 'arrival':
      return { kind: 'arrival', answer: weighArrival(graph, job.ask) };
    default: {
      const exhausted: never = job;
      throw new Error(`A route job of no known kind: ${JSON.stringify(exhausted)}`);
    }
  }
}

parentPort?.on('message', (work: LapWork) => {
  let done: LapWorkDone;
  try {
    setTuning(work.tuning);
    const graph = realmOf(work.file);
    done = { id: work.id, ...answerOf(graph, work) };
  } catch (error) {
    done = { id: work.id, error: errorMessage(error) };
  }
  parentPort?.postMessage(done);
});
