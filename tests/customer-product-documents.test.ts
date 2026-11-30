import fs from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { sanitizePortalActionError } from "@/server/ecommerce/portal-action-errors";
import {
  CUSTOMER_DOCUMENT_TYPES,
  customerDocumentDownloadPath,
  customerDocumentDownloadUrl,
  documentAppliesToProduct,
  filterDocumentsForProduct,
  normalizeCustomerDocumentType,
  planCustomerDocumentStoragePath,
  serializeDocumentsForWooFeed,
  type CustomerDocumentRecord,
} from "@/server/ecommerce/customer-documents";

const DOC_A: CustomerDocumentRecord = {
  id: "11111111-1111-1111-1111-111111111111",
  title: "Mounting Specs — Solana Sofa",
  documentType: "mounting_specs",
  storagePath: "customer-docs/11111111-1111-1111-1111-111111111111/mounting.pdf",
  originalFilename: "mounting.pdf",
  contentType: "application/pdf",
  byteSize: 12000,
  sortOrder: 10,
  isPublished: true,
  applicableTags: [],
  applicableCategories: [],
  assignedSkus: ["SA-SOL-S-72"],
};

const DOC_B: CustomerDocumentRecord = {
  id: "22222222-2222-2222-2222-222222222222",
  title: "Umbrella Install FAQ",
  documentType: "faqs_installation",
  storagePath: "customer-docs/22222222-2222-2222-2222-222222222222/faq.pdf",
  originalFilename: "faq.pdf",
  contentType: "application/pdf",
  byteSize: 8000,
  sortOrder: 20,
  isPublished: true,
  applicableTags: ["umbrella"],
  applicableCategories: ["umbrellas"],
  assignedSkus: [],
};

const DOC_DRAFT: CustomerDocumentRecord = {
  id: "33333333-3333-3333-3333-333333333333",
  title: "Internal only",
  documentType: "other",
  storagePath: "customer-docs/33333333-3333-3333-3333-333333333333/internal.pdf",
  originalFilename: "internal.pdf",
  contentType: "application/pdf",
  byteSize: 1000,
  sortOrder: 5,
  isPublished: false,
  applicableTags: [],
  applicableCategories: [],
  assignedSkus: ["SA-SOL-S-72"],
};

const DOC_ORPHAN: CustomerDocumentRecord = {
  id: "44444444-4444-4444-4444-444444444444",
  title: "Unscoped published PDF",
  documentType: "care_guide",
  storagePath: "customer-docs/44444444-4444-4444-4444-444444444444/care.pdf",
  originalFilename: "care.pdf",
  contentType: "application/pdf",
  byteSize: 2000,
  sortOrder: 30,
  isPublished: true,
  applicableTags: [],
  applicableCategories: [],
  assignedSkus: [],
};

describe("customer product documents — types & storage plan", () => {
  it("normalizes known document types and falls back to other", () => {
    expect(CUSTOMER_DOCUMENT_TYPES).toContain("mounting_specs");
    expect(normalizeCustomerDocumentType("faqs_installation")).toBe("faqs_installation");
    expect(normalizeCustomerDocumentType("nope")).toBe("other");
  });

  it("plans a private customer-docs storage path for PDFs only", () => {
    const ok = planCustomerDocumentStoragePath({
      documentId: "11111111-1111-1111-1111-111111111111",
      filename: "Mounting Specs.pdf",
    });
    expect(ok.ok).toBe(true);
    if (ok.ok) {
      expect(ok.path).toBe(
        "customer-docs/11111111-1111-1111-1111-111111111111/Mounting_Specs.pdf",
      );
      expect(ok.contentType).toBe("application/pdf");
    }
    expect(
      planCustomerDocumentStoragePath({
        documentId: "11111111-1111-1111-1111-111111111111",
        filename: "evil.exe",
      }).ok,
    ).toBe(false);
  });
});

describe("customer product documents — assignment & filtering", () => {
  it("applies when SKU is explicitly assigned", () => {
    expect(
      documentAppliesToProduct(DOC_A, { globalSku: "SA-SOL-S-72" }),
    ).toBe(true);
    expect(
      documentAppliesToProduct(DOC_A, { globalSku: "SA-OTHER-S-60" }),
    ).toBe(false);
  });

  it("applies via optional tags / categories without SKU assignment", () => {
    expect(
      documentAppliesToProduct(DOC_B, {
        globalSku: "UMB-CANT-11",
        tags: ["Umbrella", "cantilever"],
      }),
    ).toBe(true);
    expect(
      documentAppliesToProduct(DOC_B, {
        globalSku: "UMB-CANT-11",
        collectionLabel: "Umbrellas",
      }),
    ).toBe(true);
    expect(
      documentAppliesToProduct(DOC_B, {
        globalSku: "SA-SOL-S-72",
        tags: ["sofa"],
        collectionLabel: "Solana",
      }),
    ).toBe(false);
  });

  it("never leaks unpublished or unscoped docs onto unrelated products", () => {
    const forSofa = filterDocumentsForProduct(
      [DOC_A, DOC_B, DOC_DRAFT, DOC_ORPHAN],
      { globalSku: "SA-SOL-S-72", tags: ["sofa"] },
    );
    expect(forSofa.map((d) => d.id)).toEqual([DOC_A.id]);

    const forUmbrella = filterDocumentsForProduct(
      [DOC_A, DOC_B, DOC_DRAFT, DOC_ORPHAN],
      { globalSku: "UMB-CANT-11", tags: ["umbrella"] },
    );
    expect(forUmbrella.map((d) => d.id)).toEqual([DOC_B.id]);
  });
});

describe("customer product documents — feed serialization", () => {
  it("serializes stable Hub download URLs and omits storage paths", () => {
    const serialized = serializeDocumentsForWooFeed(
      filterDocumentsForProduct([DOC_A, DOC_ORPHAN], { globalSku: "SA-SOL-S-72" }),
      "https://hub.ccpatio.com",
    );
    expect(serialized).toHaveLength(1);
    expect(serialized[0]?.downloadUrl).toBe(
      `https://hub.ccpatio.com${customerDocumentDownloadPath(DOC_A.id)}`,
    );
    expect(JSON.stringify(serialized)).not.toContain("storagePath");
    expect(JSON.stringify(serialized)).not.toContain("customer-docs/");
    expect(customerDocumentDownloadUrl(DOC_A.id)).toBe(
      customerDocumentDownloadPath(DOC_A.id),
    );
  });

  it("woo-pull-feed types and builders expose _ccpatio_documents_json", () => {
    const feedSrc = fs.readFileSync(
      path.resolve(process.cwd(), "src/server/ecommerce/woo-pull-feed.ts"),
      "utf8",
    );
    expect(feedSrc).toContain("_ccpatio_documents_json");
    expect(feedSrc).toContain("customerDocuments");
    expect(feedSrc).toContain("filterDocumentsForProduct");
    expect(feedSrc).toContain("serializeDocumentsForWooFeed");
  });

  it("schema + migration + download route + drawer wiring exist", () => {
    const schema = fs.readFileSync(
      path.resolve(process.cwd(), "src/server/db/schema.ts"),
      "utf8",
    );
    expect(schema).toContain("ecommerce_customer_documents");
    expect(schema).toContain("ecommerce_customer_document_products");

    const migration = fs.readFileSync(
      path.resolve(
        process.cwd(),
        "src/server/db/migrations/0071_customer_product_documents.sql",
      ),
      "utf8",
    );
    expect(migration).toContain("CREATE TABLE IF NOT EXISTS \"ecommerce_customer_documents\"");
    expect(migration).toContain("ecommerce_customer_document_products");

    const journal = fs.readFileSync(
      path.resolve(process.cwd(), "src/server/db/migrations/meta/_journal.json"),
      "utf8",
    );
    expect(journal).toContain("0071_customer_product_documents");

    const route = fs.readFileSync(
      path.resolve(
        process.cwd(),
        "src/app/api/ecommerce/customer-documents/[id]/download/route.ts",
      ),
      "utf8",
    );
    expect(route).toContain("is_published");
    expect(route).toContain("createAssetSignedDownload");

    const drawer = fs.readFileSync(
      path.resolve(
        process.cwd(),
        "src/app/embed/admin/master-catalog/ecommerce/PortalProductDrawer.tsx",
      ),
      "utf8",
    );
    expect(drawer).toContain("portal-drawer-documents");
    expect(drawer).toContain("presignCustomerDocumentUploadAction");
    expect(drawer).toContain("setCustomerDocumentProductAssignmentAction");

    const actions = fs.readFileSync(
      path.resolve(process.cwd(), "src/app/embed/admin/master-catalog/actions.ts"),
      "utf8",
    );
    expect(actions).toContain("confirmCustomerDocumentUploadAction");
    expect(actions).toContain("sanitizePortalActionError");
  });

  it("sanitizePortalActionError never leaks customer document SQL", () => {
    const raw =
      'Failed query: insert into "ecommerce_customer_documents" ("title") values ($1) params: Mounting';
    const sanitized = sanitizePortalActionError(raw);
    expect(sanitized).not.toMatch(/insert into/i);
    expect(sanitized).not.toContain("ecommerce_customer_documents");
    expect(sanitized.toLowerCase()).toContain("product document");
  });
});
