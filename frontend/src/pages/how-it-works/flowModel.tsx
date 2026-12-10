// The How It Works diagram: three horizontal lanes (A data · B workflow · C collaboration) on one canvas.
// Coordinates are in diagram units (W × H); FlowDiagram scales the whole canvas down to the container.
import {
  AtSign, CircleDollarSign, Database, Factory, Layers, MessageCircleQuestion, MessagesSquare, PackageCheck,
  Radio, Route, Scale, ShieldCheck, Target, Truck, UserRound, Zap,
} from "lucide-react";
import type { FlowEdge, FlowNode, FlowZone } from "../../components/FlowDiagram";
import { SimulatedSapTag, STAGE_COLOR } from "../../components/domain";
import type { Stage, StageInfo } from "../../lib/types";

export const W = 1240;
export const H = 600;

export const TEAL = "hsl(var(--db-teal))";
export const PRIMARY = "hsl(var(--primary))";
export const ORANGE = "hsl(var(--db-orange))";
export const SAP = "hsl(var(--stage-sap))";
const EXTERNAL = "hsl(var(--muted-foreground))";
const SUCCESS = "hsl(var(--success))";
const IC = { size: 14 } as const;

/** Horizontal lane bands drawn behind the diagram (FlowDiagram's own lanes are vertical columns). */
export interface Band {
  id: "A" | "B" | "C";
  y: number;
  h: number;
  color: string;
  label: string;
  hint: string;
  /** optional caption block in the band's empty left area */
  caption?: string;
}

export const BANDS: Band[] = [
  { id: "A", y: 0, h: 176, color: TEAL, label: "A · Data", hint: "" },
  { id: "B", y: 186, h: 218, color: PRIMARY, label: "B · Workflow", hint: "sequential approval, routed right the first time" },
  {
    id: "C", y: 414, h: 186, color: ORANGE, label: "C · Collaboration", hint: "inline, asynchronous, visible",
    caption: "Every question, comment, mention, notification and event is a row in the Lakebase app schema — written in the same transaction as the workflow change and audited.",
  },
];

/** Dashed boundary of the Databricks platform — the source systems sit outside it. */
export const ZONE: FlowZone = {
  points: [[204, 4], [W - 4, 4], [W - 4, H - 4], [4, H - 4], [4, 176], [204, 176]],
  label: "Databricks platform",
  color: "hsl(var(--muted-foreground))",
};

const STAGE_FALLBACK: Record<Stage, { checks: string; sla: number | null }> = {
  FINANCE: { checks: "P&L owner of the shipping franchise and region", sla: null },
  TRADE: { checks: "Importing region: registration, export class", sla: null },
  IBP: { checks: "Receiving planner: supply / demand balance", sla: null },
};

function Chip({ children, color }: { children: string; color: string }) {
  return (
    <span className="inline-flex items-center whitespace-nowrap rounded-full border px-1.5 py-px text-[9.5px] font-bold leading-tight"
      style={{ color, borderColor: `color-mix(in srgb, ${color} 40%, transparent)`, background: `color-mix(in srgb, ${color} 10%, transparent)` }}>
      {children}
    </span>
  );
}

function stageNode(stage: Stage, id: string, x: number, step: number, icon: FlowNode["icon"], title: string, info: StageInfo | undefined): FlowNode {
  const color = STAGE_COLOR[stage];
  const sla = info?.default_sla_hours ?? STAGE_FALLBACK[stage].sla;
  return {
    id, x, y: 244, w: 130, h: 120, step, title, icon, accent: color,
    subtitle: info?.checks || STAGE_FALLBACK[stage].checks,
    body: sla ? <div className="mt-auto"><Chip color={color}>{`SLA ${sla} h`}</Chip></div> : undefined,
  };
}

/** Nodes; stage subtitles + SLA chips come from GET /api/reference when it has loaded. */
export function buildNodes(stages: StageInfo[] | null | undefined): FlowNode[] {
  const byStage = (s: Stage) => (stages ?? []).find((x) => x?.stage === s);
  return [
    // ---- lane A: data (teal)
    {
      id: "ext", x: 16, y: 38, w: 170, h: 116, step: 1, title: "SAP S/4HANA · IBP · rate card", icon: <Factory {...IC} />, accent: EXTERNAL,
      subtitle: "Stock, demand forecast, lane costs",
      body: <div className="mt-auto"><Chip color={EXTERNAL}>outside the platform</Chip></div>,
    },
    { id: "bronze", x: 278, y: 44, w: 170, h: 104, step: 2, title: "Bronze", subtitle: "Raw extracts land in Unity Catalog, as delivered", icon: <Database {...IC} />, accent: TEAL },
    { id: "silver", x: 540, y: 44, w: 170, h: 104, step: 3, title: "Silver", subtitle: "Conformed stock positions, forecast, lanes", icon: <Layers {...IC} />, accent: TEAL },
    { id: "gold", x: 802, y: 44, w: 170, h: 104, step: 4, title: "Gold", subtitle: "Excess positions and scored recommended moves", icon: <Target {...IC} />, accent: TEAL },
    { id: "serving", x: 1064, y: 44, w: 170, h: 104, step: 5, title: "Lakebase serving", subtitle: "Gold synced into Postgres — millisecond reads", icon: <Zap {...IC} />, accent: TEAL },

    // ---- lane B: workflow (primary)
    { id: "planner", x: 16, y: 244, w: 140, h: 120, step: 6, title: "Demand planner", subtitle: "Raises a request from a recommended move", icon: <UserRound {...IC} />, accent: PRIMARY },
    {
      id: "routing", x: 189, y: 234, w: 200, h: 140, step: 7, title: "Routing engine", icon: <Route {...IC} />, accent: PRIMARY,
      subtitle: "Business-authored rules, resolved deterministically before submit",
      body: (
        <div className="mt-auto flex flex-wrap gap-1">
          <Chip color={PRIMARY}>franchise × region</Chip>
          <Chip color={PRIMARY}>OOO → delegate</Chip>
          <Chip color={PRIMARY}>inactive → backup</Chip>
          <Chip color={PRIMARY}>gap → CoE queue</Chip>
          <Chip color={PRIMARY}>VP value band</Chip>
        </div>
      ),
    },
    stageNode("FINANCE", "finance", 422, 8, <CircleDollarSign {...IC} />, "Finance", byStage("FINANCE")),
    stageNode("TRADE", "trade", 585, 9, <ShieldCheck {...IC} />, "Trade compliance", byStage("TRADE")),
    stageNode("IBP", "ibp", 748, 10, <Scale {...IC} />, "IBP", byStage("IBP")),
    {
      id: "sap", x: 911, y: 244, w: 164, h: 120, step: 11, title: "Stock transport order", icon: <Truck {...IC} />, accent: SAP,
      subtitle: "STO, goods issue, transit",
      body: <div className="mt-auto"><SimulatedSapTag /></div>,
    },
    { id: "gr", x: 1102, y: 244, w: 122, h: 120, step: 12, title: "Goods receipt", subtitle: "Stock lands at the destination — done", icon: <PackageCheck {...IC} />, accent: SUCCESS },

    // ---- lane C: collaboration (orange)
    { id: "info", x: 300, y: 472, w: 170, h: 100, step: 13, title: "Info request", subtitle: "Asked on the request — the SLA clock pauses", icon: <MessageCircleQuestion {...IC} />, accent: ORANGE },
    { id: "comments", x: 506, y: 472, w: 150, h: 100, step: 14, title: "Threaded comments", subtitle: "Stage-tagged, resolvable, on the request", icon: <MessagesSquare {...IC} />, accent: ORANGE },
    { id: "mentions", x: 692, y: 472, w: 150, h: 100, step: 15, title: "@mentions → notifications", subtitle: "The right person is pinged, not a mailing list", icon: <AtSign {...IC} />, accent: ORANGE },
    { id: "appschema", x: 878, y: 472, w: 170, h: 100, step: 16, title: "Lakebase app schema", subtitle: "System of record: one transaction per write, audited", icon: <Database {...IC} />, accent: ORANGE },
    { id: "feed", x: 1084, y: 472, w: 140, h: 100, step: 17, title: "Live feed", subtitle: "Every open screen updates in seconds", icon: <Radio {...IC} />, accent: ORANGE },
  ];
}

export const EDGES: FlowEdge[] = [
  // A
  { from: "ext", to: "bronze", color: TEAL, dots: 2, label: "extract" },
  { from: "bronze", to: "silver", color: TEAL, dots: 2, label: "quality gates" },
  { from: "silver", to: "gold", color: TEAL, dots: 2, label: "score moves" },
  { from: "gold", to: "serving", color: TEAL, dots: 2, label: "synced tables" },
  // A → B (carriage return)
  { from: "serving", to: "planner", fromSide: "bottom", toSide: "top", color: TEAL, dots: 3, label: "recommended moves" },
  // B
  { from: "planner", to: "routing", color: PRIMARY, dots: 2 },
  { from: "routing", to: "finance", color: PRIMARY, dots: 2 },
  { from: "finance", to: "trade", color: PRIMARY, dots: 2 },
  { from: "trade", to: "ibp", color: PRIMARY, dots: 2 },
  { from: "ibp", to: "sap", color: SAP, dots: 2 },
  { from: "sap", to: "gr", color: SAP, dots: 2 },
  // B → C (any approver can ask)
  { from: "finance", to: "info", fromSide: "bottom", toSide: "top", toAt: 0.3, color: ORANGE, dots: 1, dashed: true, label: "ask inline" },
  { from: "trade", to: "info", fromSide: "bottom", toSide: "top", toAt: 0.55, color: ORANGE, dots: 1, dashed: true },
  { from: "ibp", to: "info", fromSide: "bottom", toSide: "top", toAt: 0.8, color: ORANGE, dots: 1, dashed: true },
  // C
  { from: "info", to: "comments", color: ORANGE, dots: 2 },
  { from: "comments", to: "mentions", color: ORANGE, dots: 2 },
  { from: "mentions", to: "appschema", color: ORANGE, dots: 2 },
  { from: "appschema", to: "feed", color: ORANGE, dots: 2 },
];

export interface StepGroup {
  id: string;
  range: string;
  title: string;
  color: string;
  nodes: string[];
  text: string;
}

export const STEP_GROUPS: StepGroup[] = [
  {
    id: "data", range: "1–5", title: "Spot the excess", color: TEAL, nodes: ["ext", "bronze", "silver", "gold", "serving"],
    text: "SAP stock, the IBP demand forecast and the logistics rate card land in Unity Catalog. Gold matches excess at one site to a shortfall at another, scores every move, and Lakebase serves it in milliseconds.",
  },
  {
    id: "route", range: "6–7", title: "Route it right, before submit", color: PRIMARY, nodes: ["planner", "routing"],
    text: "A planner raises a request from a recommended move. The routing engine resolves all three approvers up front — out-of-office delegates, backups for approvers who changed role, the CoE fallback queue and the VP value band — and shows the result before submit.",
  },
  {
    id: "approve", range: "8–10", title: "Sequential approval", color: STAGE_COLOR.FINANCE, nodes: ["finance", "trade", "ibp"],
    text: "Finance, then Trade compliance, then IBP. Each step has an SLA clock, nudges and an audited decision; a reroute needs a reason code and feeds the rule-fix insights.",
  },
  {
    id: "execute", range: "11–12", title: "Execute in SAP (simulated)", color: SAP, nodes: ["sap", "gr"],
    text: "After IBP the request is ready for SAP: the app creates a stock transport order, goods issue and goods receipt. The SAP connector is simulated and labelled that way everywhere.",
  },
  {
    id: "collab", range: "13–17", title: "Ask inline, see it live", color: ORANGE, nodes: ["info", "comments", "mentions", "appschema", "feed"],
    text: "An approver who needs context asks on the request itself: the step pauses its SLA, @mentions notify the right people, and every change lands in the Lakebase app schema and on every open screen within seconds.",
  },
];
