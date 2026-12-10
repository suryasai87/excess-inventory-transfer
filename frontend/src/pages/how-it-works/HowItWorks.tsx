import { motion, MotionConfig } from "framer-motion";
import { ArrowRight, CalendarRange, Eye, MessagesSquare, Workflow } from "lucide-react";
import { Link } from "react-router-dom";
import { Card } from "../../components/Card";
import { PageHeader } from "../../components/PageHeader";
import { useAppState } from "../../context/AppState";
import { useApi } from "../../hooks/useApi";
import type { Baseline } from "../../lib/types";
import { BaselineSection } from "./BaselineSection";
import { FlowCanvas } from "./FlowCanvas";
import { WhereItRuns } from "./WhereItRuns";

const PILLARS = [
  { icon: Eye, title: "Real-time visibility", text: "Every request, step, SLA and decision on one board and one live feed — no status-chasing.", to: "/command-center", cta: "Command Center" },
  { icon: MessagesSquare, title: "Context, inline", text: "Threaded comments, @mentions and structured info requests that pause the SLA instead of email loops.", to: "/inbox", cta: "My Inbox" },
  { icon: CalendarRange, title: "Sprint-style planning", text: "A board by stage plus two-week transfer waves with capacity, burndown and velocity.", to: "/waves", cta: "Transfer Waves" },
];

function Hero() {
  return (
    <motion.section initial={{ opacity: 0, y: 12 }} animate={{ opacity: 1, y: 0 }} transition={{ duration: 0.5, ease: "easeOut" }}
      className="glass relative overflow-hidden rounded-2xl p-5 md:p-6" data-testid="hero">
      <div aria-hidden="true" className="pointer-events-none absolute -right-24 -top-24 h-72 w-72 rounded-full"
        style={{ background: "radial-gradient(circle, hsl(var(--primary) / 0.22), transparent 65%)" }} />
      <div aria-hidden="true" className="pointer-events-none absolute -bottom-28 left-1/3 h-64 w-64 rounded-full"
        style={{ background: "radial-gradient(circle, hsl(var(--db-teal) / 0.14), transparent 65%)" }} />
      <p className="relative max-w-4xl text-ui-xl font-extrabold leading-snug tracking-tight md:text-ui-2xl">
        Excess in one region is a shortfall in another.{" "}
        <span style={{ backgroundImage: "linear-gradient(90deg, hsl(var(--primary-strong)), hsl(var(--db-teal)))", WebkitBackgroundClip: "text", backgroundClip: "text", color: "transparent" }}>
          Move it in days, not weeks
        </span>{" "}— routed to
        the right approver the first time, with every question asked on the request itself.
      </p>
      <div className="relative mt-5 grid gap-3 md:grid-cols-3">
        {PILLARS.map((p, i) => (
          <motion.div key={p.title} initial={{ opacity: 0, y: 12 }} animate={{ opacity: 1, y: 0 }}
            transition={{ duration: 0.45, ease: "easeOut", delay: 0.15 + i * 0.07 }}
            whileHover={{ y: -2 }} className="rounded-xl border border-border/80 bg-card/50 p-3.5">
            <div className="flex items-center gap-2">
              <span className="grid h-7 w-7 place-items-center rounded-lg bg-primary/12 text-primary"><p.icon size={15} /></span>
              <span className="text-ui-sm font-bold">{p.title}</span>
            </div>
            <p className="mt-1.5 text-ui-xs leading-relaxed text-muted-foreground">{p.text}</p>
            <Link to={p.to} className="mt-2 inline-flex items-center gap-1 text-ui-xs font-semibold text-primary hover:underline">
              {p.cta} <ArrowRight size={12} />
            </Link>
          </motion.div>
        ))}
      </div>
    </motion.section>
  );
}

/** The app's intro: hero, the animated three-lane flow + steps, the legacy baseline → fixes, and Where it runs. */
export default function HowItWorks() {
  const baseline = useApi<Baseline>("/baseline");
  const { reference } = useAppState();
  return (
    <MotionConfig reducedMotion="user">
      <div className="space-y-5" data-testid="how-it-works">
        <PageHeader eyebrow={reference?.company ? `Demand CoE · ${reference.company}` : "Demand CoE"} title="How It Works" icon={<Workflow size={18} />}
          why="Cross-region transfers of excess inventory need Finance → Trade compliance → IBP sign-off before SAP. This app routes each approval to the right person up front, keeps the conversation on the request and shows every step live."
          meta={baseline} />
        <Hero />
        <Card title="One flow, three lanes" delay={2}
          subtitle="Data (teal) feeds the workflow (blue); collaboration (orange) happens inline at every approval step. Numbers match the steps below.">
          <FlowCanvas stages={reference?.stages} />
        </Card>
        <BaselineSection state={baseline} />
        <WhereItRuns />
      </div>
    </MotionConfig>
  );
}
