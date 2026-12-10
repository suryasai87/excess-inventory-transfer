import { lazy } from "react";
import { Navigate, RouteObject } from "react-router-dom";
import { DEFAULT_ROUTE } from "./shell/nav";
import { Layout } from "./shell/Layout";

// Every page is a lazy chunk; Layout wraps each in an ErrorBoundary (reset on navigation) + Suspense.
const HowItWorks = lazy(() => import("./pages/how-it-works/HowItWorks"));
const CommandCenter = lazy(() => import("./pages/command-center/CommandCenter"));
const Board = lazy(() => import("./pages/board/Board"));
const RequestPage = lazy(() => import("./pages/request/RequestPage"));
const InboxPage = lazy(() => import("./pages/inbox/InboxPage"));
const Opportunities = lazy(() => import("./pages/opportunities/Opportunities"));
const Waves = lazy(() => import("./pages/waves/Waves"));
const Routing = lazy(() => import("./pages/routing/Routing"));
const DataModel = lazy(() => import("./pages/data-model/DataModel"));
const Admin = lazy(() => import("./pages/admin/Admin"));
const NotFound = lazy(() => import("./pages/NotFound"));

export const PAGE_ROUTES: RouteObject[] = [
  { index: true, element: <Navigate to={DEFAULT_ROUTE} replace /> },
  { path: "how-it-works", element: <HowItWorks /> },
  { path: "command-center", element: <CommandCenter /> },
  { path: "board", element: <Board /> },
  { path: "requests/:requestId", element: <RequestPage /> },
  { path: "inbox", element: <InboxPage /> },
  { path: "opportunities", element: <Opportunities /> },
  { path: "waves", element: <Waves /> },
  { path: "waves/:waveId", element: <Waves /> },
  { path: "routing", element: <Routing /> },
  { path: "data-model", element: <DataModel /> },
  { path: "admin", element: <Admin /> },
  { path: "*", element: <NotFound /> },
];

export const ROUTES: RouteObject[] = [{ path: "/", element: <Layout />, children: PAGE_ROUTES }];
