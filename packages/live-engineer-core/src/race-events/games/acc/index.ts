import type { GameCallouts } from "../../types";
import { accSession } from "./session";
import { accStrategy } from "./strategy";
import { accCarHealth } from "./car-health";
import { accRaceControl } from "./race-control";
import { accConditions } from "./conditions";
import { accOpponents } from "./opponents";

export const acc: GameCallouts<"acc"> = {
  ...accSession,
  ...accStrategy,
  ...accCarHealth,
  ...accRaceControl,
  ...accConditions,
  ...accOpponents,
};
