import { describe, it, expect } from "vitest";
import fs from "node:fs";
import path from "node:path";
import ts from "typescript";
import { BANNED_TERMS_PATTERNS } from "@/lib/intake/copy";

function scanFiles(relDir: string): string[] {
  const fullDir = path.resolve(process.cwd(), relDir);
  if (!fs.existsSync(fullDir)) return [];
  const entries = fs.readdirSync(fullDir, { withFileTypes: true });
  const files: string[] = [];
  for (const entry of entries) {
    const fullPath = path.join(fullDir, entry.name);
    if (entry.isDirectory()) {
      files.push(...scanFiles(path.relative(process.cwd(), fullPath)));
    } else if (entry.isFile() && /\.(ts|tsx)$/.test(entry.name)) {
      files.push(path.relative(process.cwd(), fullPath).replace(/\\/g, "/"));
    }
  }
  return files;
}

describe("Embed Copy Guard (Banned Terms Purge)", () => {
  it("enforces no banned developer jargon in user-visible text", () => {
    const files = [
      ...scanFiles("src/lib/intake"),
      ...scanFiles("src/server/factory-bom/intake"),
      ...scanFiles("src/app/embed/factory-bom"),
    ].filter(
      (f) =>
        // Exclude legacy components slated for deletion in Task 11
        !f.includes("AirlockWizard") &&
        !f.includes("FunnelFork") &&
        !f.includes("IntakeDropzone") &&
        !f.includes("PacketLines")
    );

    const allowlistPath = path.resolve(process.cwd(), "tests/fixtures/embed-copy-allowlist.json");
    let allowlist: string[] = [];
    if (fs.existsSync(allowlistPath)) {
      allowlist = JSON.parse(fs.readFileSync(allowlistPath, "utf8"));
    }

    const violations: { file: string; text: string; pattern: string }[] = [];

    // Check filenames
    for (const f of files) {
      const baseName = path.basename(f);
      for (const pattern of BANNED_TERMS_PATTERNS) {
        if (pattern.test(baseName)) {
          violations.push({
            file: f,
            text: baseName,
            pattern: pattern.toString(),
          });
        }
      }
    }

    // Check file contents using AST
    for (const f of files) {
      const fullPath = path.resolve(process.cwd(), f);
      const code = fs.readFileSync(fullPath, "utf8");
      const sourceFile = ts.createSourceFile(
        fullPath,
        code,
        ts.ScriptTarget.Latest,
        true
      );

      function visit(node: ts.Node) {
        // Skip imports and exports
        if (
          ts.isImportDeclaration(node) ||
          ts.isExportDeclaration(node) ||
          ts.isImportEqualsDeclaration(node)
        ) {
          return;
        }

        // Collect JSX text
        if (ts.isJsxText(node)) {
          const text = node.getText().trim();
          if (text) checkString(text, f, true);
        }

        // Collect JSX attribute values for user-visible props
        if (ts.isJsxAttribute(node)) {
          const attrName = node.name.getText(sourceFile);
          const userVisibleAttrs = ["aria-label", "title", "placeholder", "alt", "label"];
          if (userVisibleAttrs.includes(attrName) && node.initializer) {
            if (ts.isStringLiteral(node.initializer)) {
              checkString(node.initializer.text, f, true);
            }
          }
        }

        // String literals in return statements or object properties
        if (ts.isStringLiteral(node) || ts.isNoSubstitutionTemplateLiteral(node)) {
          const parent = node.parent;
          if (
            parent &&
            !ts.isImportDeclaration(parent) &&
            !ts.isExportDeclaration(parent) &&
            !ts.isTypeNode(parent)
          ) {
            // Check property assignments or call arguments
            const text = node.text;
            if (text && text.length > 2) {
              let isJsx = false;
              // Ignore classNames, testIds, ids, keys, etc.
              if (ts.isJsxAttribute(parent)) {
                const name = parent.name.getText(sourceFile);
                if (["className", "id", "key", "href", "name", "role", "type", "data-testid"].includes(name)) {
                  return;
                }
                isJsx = true;
              } else if (ts.isJsxElement(parent) || ts.isJsxFragment(parent) || ts.isJsxExpression(parent)) {
                isJsx = true;
              }
              checkString(text, f, isJsx);
            }
          }
        }

        // Template literals (with substitutions)
        if (ts.isTemplateExpression(node)) {
          const parent = node.parent;
          if (
            parent &&
            !ts.isImportDeclaration(parent) &&
            !ts.isExportDeclaration(parent) &&
            !ts.isTypeNode(parent)
          ) {
            const isJsx = Boolean(
              parent &&
                (ts.isJsxAttribute(parent) ||
                  ts.isJsxElement(parent) ||
                  ts.isJsxFragment(parent) ||
                  ts.isJsxExpression(parent))
            );
            if (node.head.text && node.head.text.length > 2) {
              checkString(node.head.text, f, isJsx);
            }
            for (const span of node.templateSpans) {
              if (span.literal.text && span.literal.text.length > 2) {
                checkString(span.literal.text, f, isJsx);
              }
            }
          }
        }

        ts.forEachChild(node, visit);
      }

      function checkString(text: string, file: string, isJsxContext = false) {
        if (allowlist.includes(text)) return;
        for (const pattern of BANNED_TERMS_PATTERNS) {
          if (pattern.test(text)) {
            // Filter out internal code identifiers, sql table references, or internal API routes strictly in non-JSX contexts
            if (!isJsxContext && (text.startsWith("factory-bom-intake") || text.startsWith("/embed/"))) {
              continue;
            }
            violations.push({ file, text, pattern: pattern.toString() });
          }
        }
      }

      visit(sourceFile);
    }

    expect(violations).toEqual([]);
  });
});

describe("Phase A ops workspace IA helpers", () => {
  it("exposes four purpose-built views with Sync labeled System Tools", async () => {
    const {
      OPS_WORKSPACE_VIEWS,
      catalogProductsEmptyState,
      viewer3dHref,
      workspaceViewFromPortalTab,
      defaultPortalTabForWorkspace,
    } = await import("@/server/ecommerce/two-tab-portal");

    expect(OPS_WORKSPACE_VIEWS.map((v) => v.id)).toEqual([
      "catalog",
      "studio3d",
      "orders",
      "sync",
    ]);
    expect(OPS_WORKSPACE_VIEWS.map((v) => v.label)).toEqual([
      "Catalog",
      "3D & Studio",
      "Orders & Fulfillment",
      "Sync & Health",
    ]);
    const sync = OPS_WORKSPACE_VIEWS.find((v) => v.id === "sync");
    expect(sync?.systemTools).toBe(true);

    expect(viewer3dHref("fin-fly-lef-arm-sof")).toBe(
      "/viewer/3d/FIN-FLY-LEF-ARM-SOF",
    );

    const filtered = catalogProductsEmptyState({
      hasActiveFilters: true,
      listingsLoadedCount: 40,
    });
    expect(filtered.cta).toBe("clear_filters");
    expect(filtered.ctaLabel).toBe("Clear All Filters");
    expect(filtered.title.toLowerCase()).not.toContain("0 items");

    const unsynced = catalogProductsEmptyState({
      hasActiveFilters: false,
      listingsLoadedCount: 0,
    });
    expect(unsynced.cta).toBe("open_sync");
    expect(unsynced.ctaLabel).toBe("Open Sync & Health");

    expect(workspaceViewFromPortalTab("intake")).toBe("studio3d");
    expect(workspaceViewFromPortalTab("swatches_media")).toBe("studio3d");
    expect(workspaceViewFromPortalTab("sync")).toBe("sync");
    expect(workspaceViewFromPortalTab("stack_health")).toBe("sync");
    expect(workspaceViewFromPortalTab("products")).toBe("catalog");
    expect(defaultPortalTabForWorkspace("studio3d")).toBe("intake");
    expect(defaultPortalTabForWorkspace("orders")).toBe("products");
  });

  it("ships the operator SOP for workspace views", () => {
    const sop = path.resolve(process.cwd(), "docs/sop/OPS_WORKSPACE_VIEWS.md");
    expect(fs.existsSync(sop)).toBe(true);
    const body = fs.readFileSync(sop, "utf8");
    expect(body).toContain("Catalog");
    expect(body).toContain("3D & Studio");
    expect(body).toContain("Orders & Fulfillment");
    expect(body).toContain("Sync & Health");
    expect(body).toContain("Preview 3D / AR");
    expect(body).toContain("Clear All Filters");
    expect(body.toLowerCase()).not.toContain("0 items");
  });
});

describe("Phase F swatch, catalog & stack health clarity", () => {
  it("keeps fabric/powder/dekton swatch keys distinct from contradictory material copy", () => {
    const swatchesPath = path.resolve(
      process.cwd(),
      "src/server/ecommerce/storefront-swatches.ts",
    );
    const src = fs.readFileSync(swatchesPath, "utf8");
    expect(src).toContain("fabric_sku");
    expect(src).toContain("powder_sku");
    expect(src).toContain("dekton_sku");
    expect(src).toContain("acf_fabric_swatches_json");
    expect(src).toContain("acf_powder_swatches_json");
    expect(src).toContain("acf_dekton_swatches_json");
    expect(src).toContain("filterSwatchesBySurfaceProfile");
    // Fabric manifest builders must not stamp powder_sku onto fabric rows.
    expect(src).toMatch(/category === ["']fabric["']/);
    expect(src).toMatch(/ecommerceFinishesByCategory\(["']powder["']\)/);
    expect(src).toMatch(/ecommerceFinishesByCategory\(["']dekton["']\)/);
  });

  it("keeps catalog variation / SKU labels explicit in the certification portal", () => {
    const portalPath = path.resolve(
      process.cwd(),
      "src/app/embed/admin/master-catalog/ecommerce/EcommerceCertificationPortal.tsx",
    );
    const src = fs.readFileSync(portalPath, "utf8");
    expect(src).toContain('CatalogShapeFilter = "all" | "parents" | "variations"');
    // Dead MediaUploadZone (fire-and-forget) removed in h1-h10 — do not require its label.
    expect(src).not.toContain("function MediaUploadZone");
    expect(src).toContain("System-generated SKU — locked");
    expect(src).toContain("Vendor / Mill SKU");
    expect(src).toContain('title="fabric_sku"');
    expect(src).toContain('title="powder_coat"');
  });

  it("distinguishes Not configured, lane log/live modes, and probe HTTP 500", () => {
    const layout = fs.readFileSync(
      path.resolve(process.cwd(), "src/app/embed/layout.tsx"),
      "utf8",
    );
    expect(layout).toContain("Woo · not configured");
    expect(layout).toContain("Woo ledger · {snap.wooLedgerMode}");
    expect(layout).toContain("QBO ledger · {snap.qboLedgerMode}");
    expect(layout).toContain("Clover ledger · {snap.cloverLedgerMode}");
    // Ledger chips render mode values, not the "not configured" host string.
    expect(layout).not.toMatch(/Woo ledger · not configured/i);

    const stack = fs.readFileSync(
      path.resolve(process.cwd(), "src/server/ecommerce/executive-stack-health.ts"),
      "utf8",
    );
    expect(stack).toContain("Probe Failed — Click to Diagnose & Retry");
    expect(stack).toMatch(/HTTP \$\{input\.httpStatus \|\| 500\}/);
    expect(stack).toContain("WordPress PHP Critical Error");

    const portal = fs.readFileSync(
      path.resolve(
        process.cwd(),
        "src/app/embed/admin/master-catalog/ecommerce/EcommerceCertificationPortal.tsx",
      ),
      "utf8",
    );
    expect(portal).toContain("Checking Woo…");
    expect(portal).toContain("HTTP ${wooProbe.httpStatus}");
    expect(portal).toContain("Action Required —");
    expect(portal).toContain("Connected · ${wooProbe.host}");
  });

  it("ships Phase F operator playbooks and Training Hub cross-links", () => {
    const playbooks = [
      "docs/sop/ADD_3D_MODEL.md",
      "docs/sop/TEST_ORDER_PLAYBOOK.md",
      "docs/sop/FAILED_SYNC_PLAYBOOK.md",
      "docs/sop/ENV_AND_PREFLIGHT.md",
      "docs/IT_RUNBOOK.md",
      "docs/MISSION_CONTROL_RUNBOOK.md",
    ];
    for (const rel of playbooks) {
      const full = path.resolve(process.cwd(), rel);
      expect(fs.existsSync(full), rel).toBe(true);
    }

    const itRunbook = fs.readFileSync(
      path.resolve(process.cwd(), "docs/IT_RUNBOOK.md"),
      "utf8",
    );
    expect(itRunbook).toContain("## 11. Operator Playbooks");
    expect(itRunbook).toContain("### Add a product");
    expect(itRunbook).toContain("### Upload 3D models");
    expect(itRunbook).toContain("### Run a test order");
    expect(itRunbook).toContain("### Handle a failed sync");
    expect(itRunbook).toContain("### Environment badge & pre-flight checklist");
    expect(itRunbook).toContain("Woo · not configured");
    expect(itRunbook).toContain("Probe Failed");

    const mc = fs.readFileSync(
      path.resolve(process.cwd(), "docs/MISSION_CONTROL_RUNBOOK.md"),
      "utf8",
    );
    expect(mc).toContain("Hub Operator Playbooks");
    expect(mc).toContain("docs/sop/ENV_AND_PREFLIGHT.md");

    const training = fs.readFileSync(
      path.resolve(process.cwd(), "src/components/mission-control/TrainingHub.tsx"),
      "utf8",
    );
    expect(training).toContain('data-testid="operator-playbooks"');
    expect(training).toContain("Hub Operator Playbooks");
    expect(training).toContain("docs/sop/ADD_3D_MODEL.md");
    expect(training).toContain("docs/sop/FAILED_SYNC_PLAYBOOK.md");
  });

  it("frames the 3D viewer with fit pose, near/far, and R reset", () => {
    const viewer = fs.readFileSync(
      path.resolve(process.cwd(), "src/components/viewer/PhotorealisticProductViewer.tsx"),
      "utf8",
    );
    expect(viewer).toContain("computeFitPose");
    expect(viewer).toContain("minDistance");
    expect(viewer).toContain("maxDistance");
    expect(viewer).toContain("zoomSpeed");
    expect(viewer).toContain('e.key === "r"');
    expect(viewer).toContain("Reset view [R]");
    expect(viewer).toContain('data-testid="viewer-camera-reset"');
  });
});

describe("Phase G1 copy, harvest preflight & capability clarity", () => {
  it("splits Half Back vs Fly Leg SKU stems and keeps Solana at 312 S. Cedros", async () => {
    const { resolveCatCode, resolveCatDisplayLabel, formatCustomerDisplayName } =
      await import("@/lib/sku-engine");
    expect(resolveCatCode("HALF BACK BARSTOOL")).toBe("HAF-BST");
    expect(resolveCatCode("FLY LEG BARSTOOL")).toBe("FLY-BST");
    expect(resolveCatDisplayLabel("HAF-BST")).toBe("Half Back Barstool");
    expect(resolveCatDisplayLabel("FLY-BST")).toBe("Fly Leg Barstool");
    expect(formatCustomerDisplayName("acme patio co")).toBe("Acme Patio Co");

    const shipping = fs.readFileSync(
      path.resolve(process.cwd(), "src/server/ecommerce/shipping-pickup-policy.ts"),
      "utf8",
    );
    expect(shipping).toContain("312 S. Cedros Ave");
    expect(shipping).toContain("allowWhiteGloveDeskDispatch");
    expect(shipping).toContain('surface: "desk_only"');
  });

  it("keeps powder / fabric / dekton material classes from contradictory copy in harvest + health UI", () => {
    const harvest = fs.readFileSync(
      path.resolve(
        process.cwd(),
        "src/app/embed/admin/master-catalog/ecommerce/WooHarvestDiffModal.tsx",
      ),
      "utf8",
    );
    expect(harvest).toContain("Preview Pull (Dry Run)");
    expect(harvest).toContain("Queue Fill-Blank Pull");
    expect(harvest).toContain("Pre-action scope preview");
    expect(harvest).toContain("Matching SKUs with fills");
    expect(harvest).toContain("protected");
    expect(harvest.toLowerCase()).not.toContain("powdercoat");

    const health = fs.readFileSync(
      path.resolve(
        process.cwd(),
        "src/app/embed/admin/master-catalog/ecommerce/ExecutiveStackHealthStrip.tsx",
      ),
      "utf8",
    );
    expect(health).toContain("Technical Details");
    expect(health).toContain("Lane modes above are configured write policy");
    expect(health).toContain("Not configured");
    expect(health).toContain("Probe Failed");
    expect(health).toContain("HTTP");
    // Raw env keys stay behind Technical Details — not on lane chip titles.
    expect(health).not.toMatch(/title=\{`DOWNSTREAM_MUTATIONS=/);
    expect(health).not.toMatch(/title=\{`WOO_LEDGER_MODE=/);
  });

  it("wires Continue as Showroom Operator instead of silent ghost fallback", () => {
    const hold = fs.readFileSync(
      path.resolve(process.cwd(), "src/server/ghl/hold-actor.ts"),
      "utf8",
    );
    expect(hold).toContain("Continue as Showroom Operator");
    expect(hold).toContain("continueAsShowroomOperator");
    expect(hold).toContain("order_desk_operator_fallback");
    expect(hold).not.toMatch(/GHL_GHOST_USER_ID/);
    expect(hold).toContain("never auto-assigns a fallback salesperson");

    const portal = fs.readFileSync(
      path.resolve(process.cwd(), "src/app/embed/order-desk/OrderDeskPortal.tsx"),
      "utf8",
    );
    expect(portal).toContain("Continue as Showroom Operator");
    expect(portal).toContain("continueAsShowroomOperator");
    expect(portal).toContain("order-desk-continue-as-showroom-operator");
    expect(portal).not.toMatch(/GHL_GHOST_USER_ID/);
    expect(portal).not.toMatch(/auto-assign a fallback salesperson without/i);

    const page = fs.readFileSync(
      path.resolve(process.cwd(), "src/app/embed/order-desk/page.tsx"),
      "utf8",
    );
    expect(page).toContain("continueAsShowroomOperator");
    expect(page).toContain("never silently ghosts");

    const load = fs.readFileSync(
      path.resolve(process.cwd(), "src/server/quotes/load-order-desk.ts"),
      "utf8",
    );
    expect(load).toContain("continueAsShowroomOperator");

    const inventory = fs.readFileSync(
      path.resolve(process.cwd(), "src/server/actions/inventory.ts"),
      "utf8",
    );
    expect(inventory).toContain("continueAsShowroomOperator");
    expect(inventory).toContain("SHOWROOM_OPERATOR_ACTOR_ID");
  });

  it("keeps Phase 1 empty states and TaxJar quote parity copy operator-safe", () => {
    const phase1 = fs.readFileSync(
      path.resolve(
        process.cwd(),
        "src/app/embed/admin/master-catalog/ecommerce/Phase1PortalViews.tsx",
      ),
      "utf8",
    );
    expect(phase1).toContain("phase1-flat-empty");
    expect(phase1).toContain("Aluminum website");
    expect(phase1).not.toMatch(/DOWNSTREAM_MUTATIONS/);

    const shipping = fs.readFileSync(
      path.resolve(process.cwd(), "src/components/shipping/ShippingTaxjarConsole.tsx"),
      "utf8",
    );
    expect(shipping).toContain("rates-empty");
    expect(shipping).toContain("taxjar-parity");
    expect(shipping).toContain("do not connect QBO inside TaxJar");
    expect(shipping).toContain("never flips");
    expect(shipping).not.toMatch(/WOO_LEDGER_MODE\s*=\s*["']live["']/);
  });

  it("registers cad_cut_list_and_build_plan default OFF in operator-capabilities", () => {
    const caps = fs.readFileSync(
      path.resolve(process.cwd(), "src/server/ecommerce/operator-capabilities.ts"),
      "utf8",
    );
    expect(caps).toContain("cad_cut_list_and_build_plan");
    expect(caps).toContain("3d_viewer_studio_controls");
    expect(caps).toContain("batch_glb_auto_match");
    expect(caps).toContain("order_desk_operator_fallback");
    expect(caps).toContain("verbose_health_probe_details");
    expect(caps).toMatch(/id:\s*"cad_cut_list_and_build_plan"[\s\S]*?defaultEnabled:\s*false/);
    expect(caps).not.toMatch(/DOWNSTREAM_MUTATIONS\s*=/);
    expect(caps).not.toMatch(/WOO_LEDGER_MODE\s*=/);
  });
});
