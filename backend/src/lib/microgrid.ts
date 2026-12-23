/**
 * Microgrid management system (#932).
 *
 * A microgrid is a set of member meters plus local resources (solar, battery,
 * diesel) that can run either tied to the main grid or islanded. This module
 * owns:
 *
 *   - topology management (members, resources, tie-line)
 *   - island mode detection and grid synchronisation (delegates to the island
 *     state machine in gridResilience.ts)
 *   - local optimisation: dispatch local resources to cover load, keeping the
 *     battery inside its reserve band and exporting/importing the remainder
 *   - emergency protocols: load shedding and battery reserve protection
 *   - performance metrics: uptime, self-sufficiency, renewable share
 */
import { evaluateIslandMode, getIslandStatus, ingestGridSignal } from "./gridResilience.js";

export type ResourceKind = "solar" | "battery" | "diesel" | "load";

export type MicrogridResource = {
  id: string;
  kind: ResourceKind;
  /** Rated power in kW (generation for solar/diesel, capacity for battery, peak for load). */
  ratedKw: number;
  /** Current output in kW (positive = generation, negative = consumption). */
  outputKw: number;
  /** Battery state of charge, 0-100. Only meaningful for kind === "battery". */
  socPercent?: number;
};

export type MicrogridTieLine = {
  /** True when the microgrid is physically connected to the main grid. */
  connected: boolean;
  /** Power flowing over the tie line in kW (positive = import, negative = export). */
  flowKw: number;
};

export type Microgrid = {
  id: string;
  name: string;
  members: string[];
  resources: MicrogridResource[];
  tieLine: MicrogridTieLine;
  createdAt: string;
};

export type DispatchPlan = {
  microgridId: string;
  islanded: boolean;
  loadKw: number;
  generationKw: number;
  batteryKw: number;
  /** Positive = import from main grid, negative = export. */
  gridFlowKw: number;
  shedLoadKw: number;
  actions: string[];
  feasible: boolean;
  computedAt: string;
};

export type EmergencyProtocol = "none" | "load-shed" | "battery-reserve" | "blackout";

export type EmergencyStatus = {
  microgridId: string;
  protocol: EmergencyProtocol;
  reason: string;
  shedLoadKw: number;
  at: string;
};

export type MicrogridMetrics = {
  microgridId: string;
  islanded: boolean;
  selfSufficiencyPercent: number;
  renewableSharePercent: number;
  batterySocPercent: number;
  loadKw: number;
  generationKw: number;
  gridFlowKw: number;
  emergency: EmergencyProtocol;
  computedAt: string;
};

const BATTERY_RESERVE_PERCENT = Number(process.env.MICROGRID_BATTERY_RESERVE_PERCENT ?? 20);
const BATTERY_MAX_PERCENT = Number(process.env.MICROGRID_BATTERY_MAX_PERCENT ?? 95);
const BATTERY_MAX_RATE_KW = Number(process.env.MICROGRID_BATTERY_MAX_RATE_KW ?? 50);
const SHED_PRIORITY_KW = Number(process.env.MICROGRID_SHED_STEP_KW ?? 10);

const microgrids = new Map<string, Microgrid>();
const emergencies = new Map<string, EmergencyStatus>();

function notFound(id: string): Error {
  return Object.assign(new Error(`Microgrid ${id} not found`), { code: "NOT_FOUND" });
}

export function createMicrogrid(params: {
  id: string;
  name?: string;
  members?: string[];
  resources?: MicrogridResource[];
}): Microgrid {
  const existing = microgrids.get(params.id);
  if (existing) return existing;
  const grid: Microgrid = {
    id: params.id,
    name: params.name ?? params.id,
    members: [...(params.members ?? [])],
    resources: [...(params.resources ?? [])],
    tieLine: { connected: true, flowKw: 0 },
    createdAt: new Date().toISOString(),
  };
  microgrids.set(grid.id, grid);
  emergencies.set(grid.id, {
    microgridId: grid.id,
    protocol: "none",
    reason: "",
    shedLoadKw: 0,
    at: new Date().toISOString(),
  });
  return grid;
}

export function getMicrogrid(id: string): Microgrid | undefined {
  return microgrids.get(id);
}

export function listMicrogrids(): Microgrid[] {
  return [...microgrids.values()];
}

export function addMember(microgridId: string, meterId: string): Microgrid {
  const grid = microgrids.get(microgridId);
  if (!grid) throw notFound(microgridId);
  if (!grid.members.includes(meterId)) grid.members.push(meterId);
  return grid;
}

export function removeMember(microgridId: string, meterId: string): Microgrid {
  const grid = microgrids.get(microgridId);
  if (!grid) throw notFound(microgridId);
  grid.members = grid.members.filter((m) => m !== meterId);
  return grid;
}

export function upsertResource(microgridId: string, resource: MicrogridResource): Microgrid {
  const grid = microgrids.get(microgridId);
  if (!grid) throw notFound(microgridId);
  const idx = grid.resources.findIndex((r) => r.id === resource.id);
  if (idx >= 0) grid.resources[idx] = resource;
  else grid.resources.push(resource);
  return grid;
}

/** Feed a meter reading into the shared island state machine. */
export function reportGridSignal(meterId: string, frequencyHz: number, voltageV: number, now = Date.now()): void {
  ingestGridSignal(meterId, frequencyHz, voltageV, now);
}

/** Advance island detection and mirror the result onto the microgrid tie line. */
export function refreshIslandState(microgridId: string, now = Date.now()): Microgrid {
  const grid = microgrids.get(microgridId);
  if (!grid) throw notFound(microgridId);
  const status = evaluateIslandMode(now);
  grid.tieLine.connected = status.state === "grid-connected";
  return grid;
}

function totals(grid: Microgrid): { loadKw: number; generationKw: number; batterySocPercent: number } {
  let loadKw = 0;
  let generationKw = 0;
  let batterySocPercent = 0;
  for (const r of grid.resources) {
    if (r.kind === "load") loadKw += Math.abs(r.outputKw);
    else if (r.kind === "battery") batterySocPercent = r.socPercent ?? 0;
    else generationKw += Math.max(0, r.outputKw);
  }
  return { loadKw, generationKw, batterySocPercent };
}

/**
 * Local optimisation: cover load with local generation first, then the
 * battery (within its reserve band and rate limit), then the main grid when
 * connected. When islanded and still short, shed load in fixed steps.
 */
export function dispatch(microgridId: string, now = Date.now()): DispatchPlan {
  const grid = microgrids.get(microgridId);
  if (!grid) throw notFound(microgridId);

  const { loadKw, generationKw, batterySocPercent } = totals(grid);
  const islanded = !grid.tieLine.connected;
  const actions: string[] = [];

  let deficit = loadKw - generationKw;
  let batteryKw = 0;

  if (deficit > 0) {
    const canDischarge = batterySocPercent > BATTERY_RESERVE_PERCENT;
    if (canDischarge) {
      batteryKw = Math.min(deficit, BATTERY_MAX_RATE_KW);
      deficit -= batteryKw;
      actions.push(`battery discharges ${batteryKw.toFixed(1)} kW`);
    } else {
      actions.push("battery held at reserve; no discharge");
    }
  } else if (deficit < 0) {
    const surplus = -deficit;
    const canCharge = batterySocPercent < BATTERY_MAX_PERCENT;
    if (canCharge) {
      batteryKw = -Math.min(surplus, BATTERY_MAX_RATE_KW);
      deficit += Math.abs(batteryKw);
      actions.push(`battery charges ${Math.abs(batteryKw).toFixed(1)} kW`);
    }
  }

  let gridFlowKw = 0;
  let shedLoadKw = 0;
  let feasible = true;

  if (deficit > 0) {
    if (!islanded) {
      gridFlowKw = deficit;
      actions.push(`import ${deficit.toFixed(1)} kW from main grid`);
    } else {
      shedLoadKw = Math.ceil(deficit / SHED_PRIORITY_KW) * SHED_PRIORITY_KW;
      actions.push(`shed ${shedLoadKw.toFixed(1)} kW of interruptible load`);
      feasible = false;
    }
  } else if (deficit < 0) {
    const surplus = -deficit;
    if (!islanded) {
      gridFlowKw = -surplus;
      actions.push(`export ${surplus.toFixed(1)} kW to main grid`);
    } else {
      actions.push(`curtail ${surplus.toFixed(1)} kW of local generation`);
    }
  }

  grid.tieLine.flowKw = gridFlowKw;
  const battery = grid.resources.find((r) => r.kind === "battery");
  if (battery) battery.outputKw = batteryKw;

  const protocol: EmergencyProtocol = shedLoadKw > 0 ? "load-shed" : "none";
  emergencies.set(grid.id, {
    microgridId: grid.id,
    protocol,
    reason: protocol === "load-shed" ? "islanded supply deficit" : "",
    shedLoadKw,
    at: new Date(now).toISOString(),
  });

  return {
    microgridId: grid.id,
    islanded,
    loadKw,
    generationKw,
    batteryKw,
    gridFlowKw,
    shedLoadKw,
    actions,
    feasible,
    computedAt: new Date(now).toISOString(),
  };
}

/** Emergency protocol: force the microgrid into island mode and shed load. */
export function triggerEmergency(microgridId: string, reason: string, now = Date.now()): EmergencyStatus {
  const grid = microgrids.get(microgridId);
  if (!grid) throw notFound(microgridId);
  grid.tieLine.connected = false;
  const plan = dispatch(microgridId, now);
  const status: EmergencyStatus = {
    microgridId: grid.id,
    protocol: plan.shedLoadKw > 0 ? "load-shed" : "battery-reserve",
    reason,
    shedLoadKw: plan.shedLoadKw,
    at: new Date(now).toISOString(),
  };
  emergencies.set(grid.id, status);
  return status;
}

export function getEmergencyStatus(microgridId: string): EmergencyStatus {
  const status = emergencies.get(microgridId);
  if (!status) throw notFound(microgridId);
  return status;
}

/** Clear an emergency and allow the tie line to reconnect. */
export function clearEmergency(microgridId: string, now = Date.now()): EmergencyStatus {
  const grid = microgrids.get(microgridId);
  if (!grid) throw notFound(microgridId);
  grid.tieLine.connected = true;
  const status: EmergencyStatus = {
    microgridId: grid.id,
    protocol: "none",
    reason: "",
    shedLoadKw: 0,
    at: new Date(now).toISOString(),
  };
  emergencies.set(grid.id, status);
  return status;
}

export function getMetrics(microgridId: string, now = Date.now()): MicrogridMetrics {
  const grid = microgrids.get(microgridId);
  if (!grid) throw notFound(microgridId);
  const { loadKw, generationKw, batterySocPercent } = totals(grid);
  const renewableKw = grid.resources
    .filter((r) => r.kind === "solar")
    .reduce((sum, r) => sum + Math.max(0, r.outputKw), 0);
  const served = Math.min(loadKw, generationKw + Math.abs(grid.tieLine.flowKw));
  const selfSufficiencyPercent = loadKw > 0 ? Math.min(100, (served / loadKw) * 100) : 100;
  const renewableSharePercent = generationKw > 0 ? (renewableKw / generationKw) * 100 : 0;
  return {
    microgridId: grid.id,
    islanded: !grid.tieLine.connected,
    selfSufficiencyPercent: Math.round(selfSufficiencyPercent * 10) / 10,
    renewableSharePercent: Math.round(renewableSharePercent * 10) / 10,
    batterySocPercent,
    loadKw,
    generationKw,
    gridFlowKw: grid.tieLine.flowKw,
    emergency: emergencies.get(grid.id)?.protocol ?? "none",
    computedAt: new Date(now).toISOString(),
  };
}

export function _resetMicrogrids(): void {
  microgrids.clear();
  emergencies.clear();
}

export { getIslandStatus };
