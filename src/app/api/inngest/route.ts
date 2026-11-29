import { serve } from "inngest/next";
import { inngest } from "@/inngest/client";
import {
  inngestFunctions,
  katanaAutonomousHeartbeat,
  qboTokenKeepalive,
} from "@/inngest/functions";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
export const maxDuration = 300;

// MDM hub registry. Serves `inngestFunctions`, including:
// - `qbo-token-keepalive` (every 45m, refreshes QBO tokens within 20m of expiry)
// - `katana-autonomous-heartbeat` (every 15m + `ccpatio/katana.sync.requested`, concurrency: 1)
// - `processWooCommerceOrder` (roadmap step 6 / step 8 ledger leg)
// Do not re-register `syncGhlOpportunity` (legacy GHL Won bus, retired).
void qboTokenKeepalive;
void katanaAutonomousHeartbeat;

export const { GET, POST, PUT } = serve({
  client: inngest,
  functions: inngestFunctions,
});
