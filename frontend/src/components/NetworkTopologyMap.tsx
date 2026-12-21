"use client";

import React, { useEffect, useMemo, useRef, useState } from "react";

export type NodeType = "grid" | "transformer" | "meter";
export type NodeStatus = "active" | "inactive" | "fault";

export interface TopologyNode {
  id: string;
  label: string;
  type: NodeType;
  status: NodeStatus;
  parentId: string | null;
  metadata: {
    capacityKw?: number;
    currentLoadKw?: number;
    voltage?: number;
    location?: string;
    owner?: string;
    lastHeartbeat?: string;
  };
}

export interface TopologyLink {
  source: string;
  target: string;
  status: NodeStatus;
  loadPercentage: number;
}

export type GridConnectionState = "grid-connected" | "islanded" | "transitioning";

export interface IslandInfo {
  id: string;
  label: string;
  nodeIds: string[];
  state: GridConnectionState;
  localGenerationKw?: number;
  localStorageKw?: number;
  sharedEnergyKw?: number;
}

export interface NetworkTopologyGraph {
  nodes: TopologyNode[];
  links: TopologyLink[];
  summary: {
    totalNodes: number;
    grids: number;
    transformers: number;
    meters: number;
    activeCount: number;
    inactiveCount: number;
    faultCount: number;
  };
  gridConnectionState?: GridConnectionState;
  islands?: IslandInfo[];
  generatedAt: string;
}

const STATUS_COLORS: Record<NodeStatus, string> = {
  active: "#10b981",
  inactive: "#9ca3af",
  fault: "#ef4444",
};

const CONNECTION_STATE_COLORS: Record<GridConnectionState, string> = {
  "grid-connected": "#10b981",
  islanded: "#f59e0b",
  transitioning: "#3b82f6",
};

const CONNECTION_STATE_LABELS: Record<GridConnectionState, string> = {
  "grid-connected": "Grid Connected",
  islanded: "Island Mode",
  transitioning: "Transitioning",
};

const SVG_EXPORT_VIEWBOX = { x: -120, y: -48, width: 1040, height: 576 };

const DEFAULT_FALLBACK_GRAPH: NetworkTopologyGraph = {
  nodes: [
    {
      id: "grid-main-1",
      label: "Primary Solar Grid Hub",
      type: "grid",
      status: "active",
      parentId: null,
      metadata: {
        capacityKw: 5000,
        currentLoadKw: 3120,
        voltage: 33000,
        location: "Central Substation A",
      },
    },
    {
      id: "tx-north-1",
      label: "North Sector Transformer T1",
      type: "transformer",
      status: "active",
      parentId: "grid-main-1",
      metadata: {
        capacityKw: 1500,
        currentLoadKw: 980,
        voltage: 11000,
        location: "North District",
      },
    },
    {
      id: "tx-south-1",
      label: "South Sector Transformer T2",
      type: "transformer",
      status: "active",
      parentId: "grid-main-1",
      metadata: {
        capacityKw: 1500,
        currentLoadKw: 1140,
        voltage: 11000,
        location: "South District",
      },
    },
    {
      id: "tx-east-1",
      label: "East Industrial Transformer T3",
      type: "transformer",
      status: "fault",
      parentId: "grid-main-1",
      metadata: {
        capacityKw: 2000,
        currentLoadKw: 1000,
        voltage: 11000,
        location: "East Industrial Zone",
      },
    },
    {
      id: "meter-101",
      label: "Meter #101 (Residential)",
      type: "meter",
      status: "active",
      parentId: "tx-north-1",
      metadata: { capacityKw: 15, currentLoadKw: 4.2, voltage: 240, location: "12 Solar Way" },
    },
    {
      id: "meter-102",
      label: "Meter #102 (Residential)",
      type: "meter",
      status: "active",
      parentId: "tx-north-1",
      metadata: { capacityKw: 15, currentLoadKw: 6.8, voltage: 240, location: "14 Solar Way" },
    },
    {
      id: "meter-103",
      label: "Meter #103 (Commercial)",
      type: "meter",
      status: "inactive",
      parentId: "tx-south-1",
      metadata: { capacityKw: 50, currentLoadKw: 0, voltage: 415, location: "88 Commerce Blvd" },
    },
    {
      id: "meter-104",
      label: "Meter #104 (Industrial)",
      type: "meter",
      status: "fault",
      parentId: "tx-east-1",
      metadata: { capacityKw: 120, currentLoadKw: 115, voltage: 415, location: "Sector 7 Factory" },
    },
  ],
  links: [
    { source: "grid-main-1", target: "tx-north-1", status: "active", loadPercentage: 65 },
    { source: "grid-main-1", target: "tx-south-1", status: "active", loadPercentage: 76 },
    { source: "grid-main-1", target: "tx-east-1", status: "fault", loadPercentage: 50 },
    { source: "tx-north-1", target: "meter-101", status: "active", loadPercentage: 28 },
    { source: "tx-north-1", target: "meter-102", status: "active", loadPercentage: 45 },
    { source: "tx-south-1", target: "meter-103", status: "inactive", loadPercentage: 0 },
    { source: "tx-east-1", target: "meter-104", status: "fault", loadPercentage: 96 },
  ],
  summary: {
    totalNodes: 8,
    grids: 1,
    transformers: 3,
    meters: 4,
    activeCount: 5,
    inactiveCount: 1,
    faultCount: 2,
  },
  gridConnectionState: "grid-connected",
  islands: [],
  generatedAt: new Date().toISOString(),
};

export const NetworkTopologyMap: React.FC = () => {
  const [graph, setGraph] = useState<NetworkTopologyGraph>(DEFAULT_FALLBACK_GRAPH);
  const [selectedNode, setSelectedNode] = useState<TopologyNode | null>(null);
  const [statusFilter, setStatusFilter] = useState<string>("all");
  const [scale, setScale] = useState<number>(1);
  const [pan, setPan] = useState<{ x: number; y: number }>({ x: 0, y: 0 });
  const [showIslands, setShowIslands] = useState<boolean>(true);
  const svgRef = useRef<SVGSVGElement>(null);
  const isDraggingRef = useRef(false);
  const lastMouseRef = useRef<{ x: number; y: number }>({ x: 0, y: 0 });

  useEffect(() => {
    const query = statusFilter !== "all" ? `?status=${statusFilter}` : "";
    fetch(`/api/network/topology${query}`)
      .then((res) => (res.ok ? res.json() : Promise.reject()))
      .then((data: NetworkTopologyGraph) => setGraph(data))
      .catch(() => {
        if (statusFilter === "all") {
          setGraph(DEFAULT_FALLBACK_GRAPH);
        } else {
          const filtered = DEFAULT_FALLBACK_GRAPH.nodes.filter((n) => n.status === statusFilter);
          setGraph({
            ...DEFAULT_FALLBACK_GRAPH,
            nodes: filtered,
            links: DEFAULT_FALLBACK_GRAPH.links.filter(
              (l) =>
                filtered.some((n) => n.id === l.source) && filtered.some((n) => n.id === l.target),
            ),
          });
        }
      });
  }, [statusFilter]);

  // Compute hierarchical D3-style tree layout coordinates
  const positionedNodes = useMemo(() => {
    const grids = graph.nodes.filter((n) => n.type === "grid");
    const transformers = graph.nodes.filter((n) => n.type === "transformer");
    const meters = graph.nodes.filter((n) => n.type === "meter");

    const map = new Map<string, TopologyNode & { x: number; y: number }>();
    const width = 800;

    grids.forEach((n, idx) => {
      map.set(n.id, { ...n, x: ((idx + 1) * width) / (grids.length + 1), y: 80 });
    });
    transformers.forEach((n, idx) => {
      map.set(n.id, { ...n, x: ((idx + 1) * width) / (transformers.length + 1), y: 220 });
    });
    meters.forEach((n, idx) => {
      map.set(n.id, { ...n, x: ((idx + 1) * width) / (meters.length + 1), y: 380 });
    });

    return map;
  }, [graph]);

  const gridConnectionState: GridConnectionState = graph.gridConnectionState ?? "grid-connected";
  const islands = useMemo(() => graph.islands ?? [], [graph.islands]);

  const islandByNodeId = useMemo(() => {
    const map = new Map<string, IslandInfo>();
    islands.forEach((island) => {
      island.nodeIds.forEach((nodeId) => map.set(nodeId, island));
    });
    return map;
  }, [islands]);

  const islandBounds = useMemo(() => {
    return islands
      .map((island) => {
        const points = island.nodeIds
          .map((nodeId) => positionedNodes.get(nodeId))
          .filter((n): n is TopologyNode & { x: number; y: number } => Boolean(n));
        if (points.length === 0) return null;
        const padding = 48;
        const minX = Math.min(...points.map((p) => p.x)) - padding;
        const maxX = Math.max(...points.map((p) => p.x)) + padding;
        const minY = Math.min(...points.map((p) => p.y)) - padding;
        const maxY = Math.max(...points.map((p) => p.y)) + padding;
        return {
          island,
          x: minX,
          y: minY,
          width: Math.max(maxX - minX, 80),
          height: Math.max(maxY - minY, 80),
        };
      })
      .filter((b): b is NonNullable<typeof b> => b !== null);
  }, [islands, positionedNodes]);

  const handleZoomIn = () => setScale((s) => Math.min(2.5, Number((s + 0.2).toFixed(2))));
  const handleZoomOut = () => setScale((s) => Math.max(0.4, Number((s - 0.2).toFixed(2))));
  const handleResetView = () => {
    setScale(1);
    setPan({ x: 0, y: 0 });
  };

  const handleExportSvg = () => {
    if (!svgRef.current) return;
    const svg = svgRef.current.cloneNode(true) as SVGSVGElement;
    svg.setAttribute(
      "viewBox",
      `${SVG_EXPORT_VIEWBOX.x} ${SVG_EXPORT_VIEWBOX.y} ${SVG_EXPORT_VIEWBOX.width} ${SVG_EXPORT_VIEWBOX.height}`,
    );
    svg.setAttribute("xmlns", "http://www.w3.org/2000/svg");
    const blob = new Blob([new XMLSerializer().serializeToString(svg)], {
      type: "image/svg+xml;charset=utf-8",
    });
    const url = URL.createObjectURL(blob);
    const link = document.createElement("a");
    link.href = url;
    link.download = "network-topology.svg";
    link.click();
    URL.revokeObjectURL(url);
  };

  const handleMouseDown = (e: React.MouseEvent<SVGSVGElement>) => {
    isDraggingRef.current = true;
    lastMouseRef.current = { x: e.clientX, y: e.clientY };
  };

  const handleMouseMove = (e: React.MouseEvent<SVGSVGElement>) => {
    if (!isDraggingRef.current) return;
    const dx = e.clientX - lastMouseRef.current.x;
    const dy = e.clientY - lastMouseRef.current.y;
    lastMouseRef.current = { x: e.clientX, y: e.clientY };
    setPan((prev) => ({ x: prev.x + dx, y: prev.y + dy }));
  };

  const handleMouseUp = () => {
    isDraggingRef.current = false;
  };

  return (
    <div className="p-6 bg-slate-900 text-white rounded-xl border border-slate-800 space-y-4">
      <div className="flex flex-wrap items-center justify-between gap-4">
        <div>
          <h2 className="text-xl font-bold">Meter Network Topology</h2>
          <p className="text-sm text-slate-400">
            Interactive hierarchy: Grid &rarr; Transformer &rarr; Smart Meters
          </p>
        </div>

        <div className="flex items-center gap-2">
          <div
            className="flex items-center gap-2 px-3 py-1.5 rounded text-sm font-semibold"
            style={{
              backgroundColor: `${CONNECTION_STATE_COLORS[gridConnectionState]}22`,
              color: CONNECTION_STATE_COLORS[gridConnectionState],
              border: `1px solid ${CONNECTION_STATE_COLORS[gridConnectionState]}`,
            }}
            data-testid="grid-connection-status"
            data-state={gridConnectionState}
          >
            <span
              className="inline-block w-2.5 h-2.5 rounded-full"
              style={{ backgroundColor: CONNECTION_STATE_COLORS[gridConnectionState] }}
              aria-hidden="true"
            />
            {CONNECTION_STATE_LABELS[gridConnectionState]}
          </div>

          {islands.length > 0 && (
            <button
              type="button"
              onClick={() => setShowIslands((v) => !v)}
              className="px-3 py-1.5 bg-slate-800 hover:bg-slate-700 rounded text-sm"
              aria-pressed={showIslands}
              data-testid="toggle-islands"
            >
              {showIslands ? "Hide Islands" : "Show Islands"}
            </button>
          )}

          <select
            aria-label="Filter by node status"
            value={statusFilter}
            onChange={(e) => setStatusFilter(e.target.value)}
            className="bg-slate-800 border border-slate-700 rounded px-3 py-1.5 text-sm"
          >
            <option value="all">All Statuses</option>
            <option value="active">Active</option>
            <option value="inactive">Inactive</option>
            <option value="fault">Fault</option>
          </select>

          <button
            type="button"
            onClick={handleZoomIn}
            className="px-3 py-1.5 bg-slate-800 hover:bg-slate-700 rounded text-sm"
            aria-label="Zoom In"
          >
            Zoom +
          </button>
          <button
            type="button"
            onClick={handleZoomOut}
            className="px-3 py-1.5 bg-slate-800 hover:bg-slate-700 rounded text-sm"
            aria-label="Zoom Out"
          >
            Zoom -
          </button>
          <button
            type="button"
            onClick={handleResetView}
            className="px-3 py-1.5 bg-slate-800 hover:bg-slate-700 rounded text-sm"
          >
            Reset View
          </button>
          <button
            type="button"
            onClick={handleExportSvg}
            className="px-3 py-1.5 bg-solar-yellow text-slate-950 hover:bg-yellow-300 rounded text-sm font-semibold"
          >
            Export SVG
          </button>
        </div>
      </div>

      <div className="grid grid-cols-1 lg:grid-cols-3 gap-6">
        <div className="lg:col-span-2 bg-slate-950 rounded-lg border border-slate-800 overflow-hidden relative">
          <svg
            role="img"
            aria-label="Network topology map of meters and their connections"
            ref={svgRef}
            viewBox={`${SVG_EXPORT_VIEWBOX.x} ${SVG_EXPORT_VIEWBOX.y} ${SVG_EXPORT_VIEWBOX.width} ${SVG_EXPORT_VIEWBOX.height}`}
            className="w-full h-[460px] cursor-grab active:cursor-grabbing"
            onMouseDown={handleMouseDown}
            onMouseMove={handleMouseMove}
            onMouseUp={handleMouseUp}
            onMouseLeave={handleMouseUp}
            data-testid="topology-svg"
          >
            <g transform={`translate(${pan.x}, ${pan.y}) scale(${scale})`}>
              {showIslands &&
                islandBounds.map(({ island, x, y, width, height }) => (
                  <g key={`island-${island.id}`} data-testid={`island-boundary-${island.id}`}>
                    <rect
                      x={x}
                      y={y}
                      width={width}
                      height={height}
                      rx={16}
                      fill={`${CONNECTION_STATE_COLORS[island.state]}14`}
                      stroke={CONNECTION_STATE_COLORS[island.state]}
                      strokeWidth={2}
                      strokeDasharray="8,6"
                    />
                    <text
                      x={x + 10}
                      y={y + 18}
                      fill={CONNECTION_STATE_COLORS[island.state]}
                      fontSize={11}
                      fontWeight={600}
                    >
                      {island.label}
                    </text>
                  </g>
                ))}

              {graph.links.map((link) => {
                const source = positionedNodes.get(link.source);
                const target = positionedNodes.get(link.target);
                if (!source || !target) return null;
                return (
                  <g key={`${link.source}-${link.target}`}>
                    <line
                      x1={source.x}
                      y1={source.y}
                      x2={target.x}
                      y2={target.y}
                      stroke={STATUS_COLORS[link.status]}
                      strokeWidth={2.5}
                      strokeDasharray={link.status === "inactive" ? "6,6" : undefined}
                    />
                    <text
                      x={(source.x + target.x) / 2}
                      y={(source.y + target.y) / 2 - 6}
                      fill="#94a3b8"
                      fontSize={10}
                      textAnchor="middle"
                    >
                      {link.loadPercentage}%
                    </text>
                  </g>
                );
              })}

              {Array.from(positionedNodes.values()).map((node) => {
                const island = islandByNodeId.get(node.id);
                const isIslanded = Boolean(island) && island?.state !== "grid-connected";
                const ringColor = island ? CONNECTION_STATE_COLORS[island.state] : undefined;
                return (
                  <g
                    key={node.id}
                    transform={`translate(${node.x}, ${node.y})`}
                    onClick={() => setSelectedNode(node)}
                    className="cursor-pointer"
                    data-testid={`topology-node-${node.id}`}
                    data-islanded={isIslanded ? "true" : "false"}
                  >
                    {isIslanded && (
                      <circle
                        r={node.type === "grid" ? 34 : node.type === "transformer" ? 28 : 23}
                        fill="none"
                        stroke={ringColor}
                        strokeWidth={2}
                        strokeDasharray="4,4"
                        data-testid={`island-ring-${node.id}`}
                      />
                    )}
                    <circle
                      r={node.type === "grid" ? 26 : node.type === "transformer" ? 20 : 15}
                      fill={STATUS_COLORS[node.status]}
                      stroke={selectedNode?.id === node.id ? "#ffffff" : "#1e293b"}
                      strokeWidth={3}
                    />
                    <text
                      y={node.type === "grid" ? 40 : 34}
                      fill="#e2e8f0"
                      fontSize={11}
                      textAnchor="middle"
                    >
                      {node.label}
                    </text>
                  </g>
                );
              })}
            </g>
          </svg>
        </div>

        <div className="bg-slate-950 rounded-lg border border-slate-800 p-4 space-y-4">
          <h3 className="font-semibold text-base border-b border-slate-800 pb-2">Node Details</h3>
          {selectedNode ? (
            <div className="space-y-2 text-sm" data-testid="node-details-panel">
              <div>
                <span className="text-slate-400">ID:</span> {selectedNode.id}
              </div>
              <div>
                <span className="text-slate-400">Name:</span> {selectedNode.label}
              </div>
              <div>
                <span className="text-slate-400">Type:</span>{" "}
                <span className="uppercase">{selectedNode.type}</span>
              </div>
              <div>
                <span className="text-slate-400">Status:</span>{" "}
                <span
                  className="px-2 py-0.5 rounded text-xs font-semibold"
                  style={{ backgroundColor: STATUS_COLORS[selectedNode.status], color: "#0f172a" }}
                >
                  {selectedNode.status}
                </span>
              </div>
              {selectedNode.metadata.location && (
                <div>
                  <span className="text-slate-400">Location:</span> {selectedNode.metadata.location}
                </div>
              )}
              {selectedNode.metadata.voltage !== undefined && (
                <div>
                  <span className="text-slate-400">Voltage:</span> {selectedNode.metadata.voltage} V
                </div>
              )}
              {selectedNode.metadata.currentLoadKw !== undefined && (
                <div>
                  <span className="text-slate-400">Load:</span>{" "}
                  {selectedNode.metadata.currentLoadKw} / {selectedNode.metadata.capacityKw} kW
                </div>
              )}
              {islandByNodeId.get(selectedNode.id) && (
                <div data-testid="node-island-info">
                  <span className="text-slate-400">Island:</span>{" "}
                  {islandByNodeId.get(selectedNode.id)?.label}{" "}
                  <span
                    className="px-2 py-0.5 rounded text-xs font-semibold"
                    style={{
                      backgroundColor:
                        CONNECTION_STATE_COLORS[islandByNodeId.get(selectedNode.id)!.state],
                      color: "#0f172a",
                    }}
                  >
                    {CONNECTION_STATE_LABELS[islandByNodeId.get(selectedNode.id)!.state]}
                  </span>
                </div>
              )}
            </div>
          ) : (
            <p className="text-sm text-slate-400">
              Click any node in the topology diagram to inspect its real-time status and metrics.
            </p>
          )}

          {islands.length > 0 && (
            <div
              className="space-y-2 text-sm border-t border-slate-800 pt-3"
              data-testid="island-summary"
            >
              <h4 className="font-semibold text-slate-300">Islands</h4>
              {islands.map((island) => (
                <div key={island.id} className="flex items-center justify-between gap-2">
                  <span className="flex items-center gap-2">
                    <span
                      className="inline-block w-2.5 h-2.5 rounded-full"
                      style={{ backgroundColor: CONNECTION_STATE_COLORS[island.state] }}
                      aria-hidden="true"
                    />
                    {island.label}
                  </span>
                  <span className="text-xs text-slate-400">
                    {island.nodeIds.length} nodes
                    {island.localGenerationKw !== undefined &&
                      ` · ${island.localGenerationKw} kW gen`}
                  </span>
                </div>
              ))}
            </div>
          )}
        </div>
      </div>
    </div>
  );
};

export default NetworkTopologyMap;
