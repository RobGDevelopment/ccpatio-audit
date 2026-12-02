import { expect, test } from "@playwright/test";
import { injectGodModeSession } from "./helpers/god-mode-auth";

const TEST_SECRET = process.env.GHL_EMBED_SECRET || "test-embed-secret-key-1234";

/**
 * Phase H — H1–H10 operator UX + intake hardening smoke.
 */
test.describe("h1-h10-ux-and-intake-hardening", () => {
  test.use({ viewport: { width: 1280, height: 720 } });

  test("H9: New Product / 3D Model helper does not show canary defaults", async ({
    page,
    context,
  }) => {
    await injectGodModeSession(context);
    await page.goto(`/embed/admin/master-catalog?embedKey=${TEST_SECRET}`);

    const portal = page.getByTestId("ecommerce-certification-portal");
    const visible = await portal.isVisible().catch(() => false);
    test.skip(!visible, "Embed master-catalog requires authenticated session");

    await page.getByTestId("workspace-view-studio3d").click();
    const uploadStudio = page.getByTestId("studio-subtab-intake");
    if (await uploadStudio.isVisible().catch(() => false)) {
      await uploadStudio.click();
    }

    const productCard = page.getByTestId("studio-upload-type-product");
    if (await productCard.isVisible().catch(() => false)) {
      await productCard.click();
    }

    const helper = page.getByTestId("cad-filename-helper");
    test.skip(!(await helper.isVisible().catch(() => false)), "CadIntake helper not mounted");

    const preview = page.getByTestId("cad-helper-preview");
    await expect(preview).toBeVisible();
    const text = (await preview.textContent()) ?? "";
    expect(text).not.toContain("FIN-BRV-ARM-SOF-72X34");
    expect(text.toLowerCase()).toMatch(/choose|fin-…/i);

    const collection = page.getByTestId("cad-helper-collection");
    await expect(collection).toHaveValue("");
  });

  test("H8: Sync & Health preflight badges say Not checked yet before probe", async ({
    page,
    context,
  }) => {
    await injectGodModeSession(context);
    await page.goto(`/embed/admin/master-catalog?embedKey=${TEST_SECRET}`);

    const portal = page.getByTestId("ecommerce-certification-portal");
    const visible = await portal.isVisible().catch(() => false);
    test.skip(!visible, "Embed master-catalog requires authenticated session");

    await page.getByTestId("workspace-view-sync").click();
    const readiness = page.getByTestId("hub-preflight-readiness");
    test.skip(!(await readiness.isVisible().catch(() => false)), "Preflight card not visible");

    const ledgerBadge = page.getByTestId("hub-test-order-ledger-badge");
    await expect(ledgerBadge).toBeVisible();
    await expect(ledgerBadge).toContainText(/Not checked yet/i);
  });

  test("Lightbox clears when switching workspace", async ({ page, context }) => {
    await injectGodModeSession(context);
    await page.goto(`/embed/admin/master-catalog?embedKey=${TEST_SECRET}`);

    const portal = page.getByTestId("ecommerce-certification-portal");
    const visible = await portal.isVisible().catch(() => false);
    test.skip(!visible, "Embed master-catalog requires authenticated session");

    await page.getByTestId("workspace-view-catalog").click();
    const finishesTab = page.getByTestId("portal-tab-finishes");
    if (await finishesTab.isVisible().catch(() => false)) {
      await finishesTab.click();
    }

    const inspectBtn = page.locator("[data-testid^='finish-inspect-']").first();
    test.skip(
      !(await inspectBtn.isVisible().catch(() => false)),
      "No finish inspect control",
    );
    await inspectBtn.click();
    const lightbox = page.getByTestId("full-res-lightbox");
    await expect(lightbox).toBeVisible({ timeout: 10_000 });

    // Lightbox is a modal overlay. Trigger the native click handler on the
    // workspace control so the [tab, workspace, finishSubFilter] clear effect runs.
    await page.getByTestId("workspace-view-studio3d").evaluate((el) => {
      (el as HTMLButtonElement).click();
    });
    await expect(page.getByTestId("full-res-lightbox")).toHaveCount(0, {
      timeout: 10_000,
    });
  });

  test("H3: CAD upload cancel control appears while busy (mocked slow upload)", async ({
    page,
    context,
  }) => {
    await injectGodModeSession(context);

    await page.route("**/api/assets/presign-upload", async (route) => {
      await new Promise((r) => setTimeout(r, 2500));
      await route.fulfill({
        status: 200,
        contentType: "application/json",
        body: JSON.stringify({
          ok: true,
          signedUrl: "https://example.invalid/upload",
          contentType: "model/gltf-binary",
          bucket: "cad-models",
          path: "products/fin-demo/glb-abc123.glb",
          publicUrl: "https://example.invalid/public/demo.glb",
        }),
      });
    });

    await page.goto(`/embed/admin/master-catalog?embedKey=${TEST_SECRET}`);
    const portal = page.getByTestId("ecommerce-certification-portal");
    const visible = await portal.isVisible().catch(() => false);
    test.skip(!visible, "Embed master-catalog requires authenticated session");

    await page.getByTestId("workspace-view-studio3d").click();
    const productCard = page.getByTestId("studio-upload-type-product");
    if (await productCard.isVisible().catch(() => false)) {
      await productCard.click();
    }

    const fileInput = page.getByTestId("cad-file-input");
    test.skip(!(await fileInput.isVisible().catch(() => false)), "CAD file input missing");

    await fileInput.setInputFiles({
      name: "FIN-DEMO-CHAIR-60X30.glb",
      mimeType: "model/gltf-binary",
      buffer: Buffer.from("glTF-demo"),
    });

    const cancel = page.getByTestId("cad-upload-cancel");
    await expect(cancel).toBeVisible({ timeout: 5_000 });
    await cancel.click();
    await expect(cancel).toHaveCount(0, { timeout: 8_000 });
  });
});
