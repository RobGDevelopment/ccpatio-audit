# CC Patio GoHighLevel 4-Stage E-Commerce Concierge Workflows

**Location ID:** `5N8TZzI6eW96vKo0ffED`  
**Pipeline Name:** `E-Commerce Orders`  
**Pipeline ID:** `giqIsZSikcQwcZ5y1CId`  
**Estimated Setup Time in GHL UI:** ~10 minutes (paste & publish)

---

## 1. Exact Pipeline Stage Map

| Hub Lifecycle Stage | GHL Stage Name | Exact GHL Stage UUID | Automated Trigger Source |
| :--- | :--- | :--- | :--- |
| `order_paid` | **New / Processing** | `d2bcc6a0-7426-4d39-bd19-87b00af00f8e` | Online checkout payment confirmed |
| `in_production` | **In Production / Katana** | `410857c6-da85-472a-90e7-92ae048ea29d` | Phoenix factory starts build |
| `ready_or_shipped` | **Ready to Ship / LTL** | `6a26fbe9-ea48-42cd-8064-6dfa237ab1b5` | Final inspection passed / Ready for pickup or freight |
| `delivered` | **Completed / Delivered** | `1d76406f-668f-463c-90e7-4f8504f9fa08` | Customer pickup completed or freight delivered |
| *(Manual / Human)* | **Cancelled / Refunded** | `4697d602-0375-4c88-b16f-c6304a773f02` | Staff review only (never auto-deleted) |

---

## 2. Contact Tag Branching Rules

Hub automatically stamps these tags on the GoHighLevel Contact when an online order arrives:

| Tag on Contact | Meaning | Workflow Branch Action |
| :--- | :--- | :--- |
| `E-Commerce` | Online store customer | Required entry filter for all 4 workflows below |
| `Factory Will Call Phoenix` | Customer selected `$0` Phoenix Factory Pickup (`2628 E Adams St, Phoenix, AZ 85043`) | Route Stage 1 & Stage 3 messages to **Phoenix Will Call** branch |
| `FedEx LTL` | Customer selected Curbside Freight Delivery | Route Stage 1 & Stage 3 messages to **Curbside Freight** branch |
| `Trade Partner` | Interior designer / trade account | Send internal **VIP Trade Concierge Alert** task + email to Showroom Lead at Stage 1 and Stage 3 |
| `Needs Attention` | Order approaching or past target promise date | Trigger internal staff escalation task only (never send to customer) |

> **Contact Safety Guardrail:** Never enable "Overwrite Contact Fields" in GHL workflow actions. All messaging uses read-only merge fields (`{{contact.first_name}}`, `{{opportunity.name}}`).

---

## 3. Ready-to-Paste Workflows (4 Stages)

### Workflow 1 — Stage 1: Order Confirmed & 24-Hour Specification Review

- **Trigger:** `Pipeline Stage Changed`
  - **In Pipeline:** `E-Commerce Orders` (`giqIsZSikcQwcZ5y1CId`)
  - **Pipeline Stage:** `New / Processing` (`d2bcc6a0-7426-4d39-bd19-87b00af00f8e`)
- **Workflow Settings:** Allow Re-entry = **Yes** (for repeat buyers); Stop on Response = **No**
- **Step 1 (VIP Branch — If Contact has tag `Trade Partner`):**
  - **Internal Notification (Email/Task to Showroom Concierge):**  
    `Trade Partner Online Order Confirmed: {{opportunity.name}} — {{contact.first_name}} {{contact.last_name}} ({{contact.phone}}). Please confirm trade delivery notes within 24 hours.`
- **Step 2 (Wait):** `2 minutes` (lets the WooCommerce receipt arrive first)
- **Step 3 (SMS to Customer):**
  > Hi {{contact.first_name}}, thank you for your custom CC Patio order! Our Phoenix craftsmen are preparing your build sheet now. Please review your frame and fabric selections within 24 hours — reply here or call (480) 949-4500 if you would like any adjustments.
- **Step 4 (If/Else Delivery Branch):**
  - **Branch A — Contact has tag `Factory Will Call Phoenix`:**
    - **Email Subject:** `Your Custom CC Patio Order Is In — Next Steps for Phoenix Pickup`
    - **Email Body:**
      > Hello {{contact.first_name}},
      >
      > Thank you for choosing CC Patio for your outdoor living space. Every piece is handcrafted to order right here at our Phoenix factory.
      >
      > **Your 24-Hour Review Window**  
      > Please take a moment to review your confirmation details (sizes, powder-coat frame finish, and Sunbrella or Ultraleather fabrics). If you would like to make any updates before fabrication begins, simply reply to this email or call our concierge team at **(480) 949-4500** within 24 hours.
      >
      > **Phoenix Factory Will Call**  
      > You selected complimentary pickup at our Phoenix Factory:  
      > **2628 E Adams St, Phoenix, AZ 85043**  
      > We will notify you as soon as your furniture enters production and again the moment final inspection is complete so we can schedule a convenient pickup window.
      >
      > Warm regards,  
      > **The CC Patio Concierge Team**  
      > (480) 949-4500 · info@ccpatio.com
  - **Branch B — Default (`FedEx LTL` Curbside Freight):**
    - **Email Subject:** `Your Custom CC Patio Order Is In — What to Expect Next`
    - **Email Body:**
      > Hello {{contact.first_name}},
      >
      > Thank you for choosing CC Patio for your outdoor living space. Every piece is handcrafted to order at our Phoenix factory.
      >
      > **Your 24-Hour Review Window**  
      > Please review your confirmation details (sizes, powder-coat frame finish, and Sunbrella or Ultraleather fabrics). If you would like any adjustments before fabrication begins, reply to this email or call our concierge team at **(480) 949-4500** within 24 hours.
      >
      > **Curbside Freight Delivery (Liftgate Included)**  
      > Once your furniture passes our Phoenix quality inspection, we will send your carrier tracking details. The freight carrier will call ahead to schedule a convenient delivery appointment directly with you.
      >
      > Warm regards,  
      > **The CC Patio Concierge Team**  
      > (480) 949-4500 · info@ccpatio.com

---

### Workflow 2 — Stage 2: Now in Production at Our Phoenix Factory

- **Trigger:** `Pipeline Stage Changed`
  - **In Pipeline:** `E-Commerce Orders` (`giqIsZSikcQwcZ5y1CId`)
  - **Pipeline Stage:** `In Production / Katana` (`410857c6-da85-472a-90e7-92ae048ea29d`)
- **Step 1 (SMS to Customer):**
  > Great news, {{contact.first_name}}! Your custom CC Patio furniture has officially entered production at our Phoenix workshop. We will reach out as soon as final inspection is complete. Questions anytime? Call (480) 949-4500.
- **Step 2 (Email to Customer):**
  - **Email Subject:** `Update: Your Custom CC Patio Furniture Is Now in Production`
  - **Email Body:**
    > Hello {{contact.first_name}},
    >
    > Your custom order is now underway on our Phoenix factory floor! Our team is fabricating your aluminum frames, applying your chosen powder-coat finish, and tailoring your outdoor cushions to your exact specifications.
    >
    > As soon as your order passes final quality inspection, we will contact you immediately with your next steps for pickup or freight delivery.
    >
    > Thank you for your patience while we craft something built to last for years to come.
    >
    > Warm regards,  
    > **The CC Patio Concierge Team**  
    > (480) 949-4500 · info@ccpatio.com

---

### Workflow 3 — Stage 3: Ready for Pickup or Freight Dispatch

- **Trigger:** `Pipeline Stage Changed`
  - **In Pipeline:** `E-Commerce Orders` (`giqIsZSikcQwcZ5y1CId`)
  - **Pipeline Stage:** `Ready to Ship / LTL` (`6a26fbe9-ea48-42cd-8064-6dfa237ab1b5`)
- **Step 1 (VIP Branch — If Contact has tag `Trade Partner`):**
  - **Internal Notification:** `Trade Partner Order Ready for Dispatch/Pickup: {{opportunity.name}} — coordinate white-glove or dock handoff with {{contact.first_name}} {{contact.last_name}}.`
- **Step 2 (If/Else Delivery Branch):**
  - **Branch A — Contact has tag `Factory Will Call Phoenix`:**
    - **SMS to Customer:**
      > {{contact.first_name}}, your custom CC Patio order has passed final inspection and is ready for pickup at our Phoenix Factory (2628 E Adams St, Phoenix, AZ 85043)! Please call (480) 949-4500 or reply here to reserve your loading window.
    - **Email Subject:** `Ready for Pickup: Your Custom CC Patio Order`
    - **Email Body:**
      > Hello {{contact.first_name}},
      >
      > Your handcrafted CC Patio furniture has passed final inspection and is wrapped and ready for pickup at our Phoenix factory!
      >
      > **Pickup Location:**  
      > CC Patio Factory Will Call  
      > **2628 E Adams St, Phoenix, AZ 85043**
      >
      > **Schedule Your Pickup Window:**  
      > Please call **(480) 949-4500** or reply to this email so our dock team can have your order staged and help load your vehicle smoothly.
      >
      > Warm regards,  
      > **The CC Patio Concierge Team**  
      > (480) 949-4500 · info@ccpatio.com
  - **Branch B — Default (`FedEx LTL` Curbside Freight):**
    - **SMS to Customer:**
      > {{contact.first_name}}, your custom CC Patio order passed final inspection and is staged for freight dispatch! Watch your inbox for tracking details — the carrier will call ahead to schedule your curbside delivery window. Questions? (480) 949-4500.
    - **Email Subject:** `Your Custom CC Patio Order Is Ready to Ship`
    - **Email Body:**
      > Hello {{contact.first_name}},
      >
      > Your custom CC Patio furniture has passed our final quality inspection and is being prepared for freight dispatch from Phoenix!
      >
      > **What to Expect on Delivery Day:**  
      > - The freight carrier will call you at {{contact.phone}} to schedule a curbside delivery appointment.  
      > - Liftgate service is included so your pallet can be lowered safely to ground level.  
      > - Please inspect the outer packaging upon arrival and note any visible transit wear on the delivery receipt before signing.
      >
      > If we can help with anything before delivery day, call **(480) 949-4500** or email **info@ccpatio.com**.
      >
      > Warm regards,  
      > **The CC Patio Concierge Team**  
      > (480) 949-4500 · info@ccpatio.com

---

### Workflow 4 — Stage 4: Delivered & Care Guide + Review Invitation

- **Trigger:** `Pipeline Stage Changed`
  - **In Pipeline:** `E-Commerce Orders` (`giqIsZSikcQwcZ5y1CId`)
  - **Pipeline Stage:** `Completed / Delivered` (`1d76406f-668f-463c-900f-4f8504f9fa08`)
- **Step 1 (Wait):** `24 hours` (gives the customer time to unbox and arrange their patio)
- **Step 2 (SMS to Customer):**
  > Hi {{contact.first_name}}, we hope you are loving your new CC Patio furniture! If you need anything at all as you get settled in, reply here or call (480) 949-4500. Enjoy your outdoor space!
- **Step 3 (Email to Customer):**
  - **Email Subject:** `Enjoy Your New CC Patio Outdoor Space (+ Quick Care Tips)`
  - **Email Body:**
    > Hello {{contact.first_name}},
    >
    > We hope your new custom CC Patio furniture looks incredible in your space!
    >
    > **Simple Care Tips to Keep It Looking New:**  
    > - **Powder-Coated Aluminum Frames:** Rinse occasionally with mild soap and fresh water using a soft cloth.  
    > - **Sunbrella & Ultraleather Cushions:** Brush off loose dust and spot-clean spills promptly with mild soap and lukewarm water.
    >
    > If you ever need replacement cushions, protective covers, or additional matching pieces down the road, our concierge team is always one call away at **(480) 949-4500** or **info@ccpatio.com**.
    >
    > Warm regards,  
    > **The CC Patio Concierge Team**
