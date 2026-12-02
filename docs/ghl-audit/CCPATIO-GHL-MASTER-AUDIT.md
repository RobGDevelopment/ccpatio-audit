# CC Patio — GoHighLevel Master Technical Audit

**Generated:** 2026-12-02 09:20 -07:00
**LocationId:** `5N8TZzI6eW96vKo0ffED` (capital **I**)  
**Snapshot dir:** `%TEMP%\ccpatio-ghl-audit-run\ccpatio-ghl-audit`  
**Mode:** Strictly read-only (GET-only API + JSON parse). No repo workspace writes.  
**SIP Domain:** `ccpatio.sip.ashburn.twilio.com`  
**Trust Center (provided):** Business Profile `BU171f49aba0ccee9ea6f509d3220d5dc7` · SHAKEN/STIR `BUdce4e88bbe80dcf6f1fd61c1508d9aa3` · CNAM `BU027e782ae99107f4914f4d64622ca611` · Voice Integrity `BUb6bcdd0e43344d1b1bc0021f89c250a2` · **A2P Brand Approved; A2P Campaign = Yet to Start**

---

## 0. Executive Findings (P0)

| Severity | Finding |
|---|---|
| **P0** | **A2P 10DLC Campaign not started**, but **14 published workflows** are named/configured as Email+SMS reminders, lead notifications, or “Message sendout.” Local SMS on `+1480…` lines is at carrier-filter risk until campaign is live. |
| **P0** | Primary IVR for main / TF / showroom bridge is a **single published workflow**: **Multi-Device Call Routing** (`9ee5d2f1-b407-4a45-bb57-837c453dd356`). Internal Gather Input / Connect Call / timeouts **not in REST payload** — UI inspection required (URLs below). |
| **P0** | **Factory Center** `+16026930128` ring-all includes **Ocean Salari with 0 permission scopes** (cannot usefully answer in-app) and **Adam Goldberg** (not on known SIP deskphone roster). **Janet Garcia (SIP 502)** is **not** on factory ring-all. |
| **P1** | **3 unnamed local DIDs** (`+14804667887`, `+14802848045`, `+14804273506`) have no inbound IVR, no linked user, no ring-all — likely **idle monthly cost**. |
| **P1** | **Voice AI agents** “My Agent 207” & “My Agent 496” exist with **zero inbound numbers, zero actions/tools, zero working hours** — unused spend / confusion risk. |
| **P1** | **Outbound SMS/email in recent sample predominantly uses toll-free `+18336906088`**, while inbound voice sample hits **default local `+14809494500`**. Split personality for brand caller ID. |
| **P2** | Staff roster: **31 accounts, 0 deleted**. Includes **Primeview agency**, **Echelon** (`mike@echelontechs.com`), and several **0-scope** seats. |
| **P2** | Calendars: **2 inactive** leftovers + **~11 orphan personal calendars** for ex-staff / agency (Allison Simmons, Kelvin Benitez, multiple Primeview). |
| **P2** | Custom objects are **only system** Contact / Opportunity / Company — **no** Hub MDM / Woo / Katana / QBO custom object. E-com middleware signal lives in **pipeline stage name** `In Production / Katana` only. |
| **Info** | Fanvil LAN: HTTP sweep earlier = **0 phones**; ARP OUI `0c-38-3e` / `40-f0-10` = **no hits** on this Wi-Fi (`192.168.0.100/24`). |
| **Info** | Conversation AI list endpoints all **404/422** on this PIT (search + non-search). |
| **Info** | Phone number API **does not return** call-recording flags, whisper, Call Connect toggles, ring timeouts, or monthly usage — those need LC Phone UI / Support. |

---

## 1. Phone Numbers — Full Crosswalk (7)

> Fields **not present** on `GET /phone-system/numbers/...` for this token: call recording, whisper, call-connect, ring timeouts, monthly/usage. Marked `N/A (API)`.

### 1.1 `+14809494500` — CCPATIO (DEFAULT)

| Field | Value |
|---|---|
| Friendly name | `CCPATIO` |
| SID | `PNb7378ccde1de451a4196aa1d0fb03b71` |
| Type / origin | local / twilio |
| Default | **true** |
| Capabilities | voice ✅ · sms ✅ · mms ✅ · fax ❌ |
| Inbound | **IVR → Multi-Device Call Routing** `9ee5d2f1-b407-4a45-bb57-837c453dd356` |
| Linked user | _(none)_ |
| Ring-all users | _(empty — routing entirely inside IVR workflow)_ |
| Forwarding | _(empty)_ |
| Group conversations | true |
| addressSid / bundleSid | null / null |
| Added / Updated | 2026-10-19 / 2026-11-08 |
| Recording / whisper / timeouts / usage | **N/A (API)** |
| Recent convo usage | Inbound **TYPE_CALL** channel account on 4/20 sample threads |

### 1.2 `+18336906088` — CC Patio (Toll-Free)

| Field | Value |
|---|---|
| Friendly name | `CC Patio` |
| SID | `PNa653db376e896b2186173ab308f91392` |
| Type | **tollFree** |
| Default | false |
| Caps | voice/sms/mms ✅ |
| Inbound | **Same IVR** Multi-Device Call Routing |
| Linked / ring-all / forward | none / empty / empty |
| Recent convo usage | **Dominant outbound SMS/email channel** (13/20 sample `lastChannelAccount`) |

### 1.3 `+16026930128` — Factory Center

| Field | Value |
|---|---|
| Friendly name | `Factory Center` |
| SID | `PN67882580175231a44d676c255f65e925` |
| Type | local |
| Inbound IVR | **null** (direct user/ring-all, not IVR) |
| Linked user | **Christian Lion** `tFih1zIm6EmmnhuSFMrp` `<clion@ccpatio.com>` |
| Ring-all | **Ocean Salari** `he8U3qlyQdmWqC1MJVjQ` (**scopes=0 ⚠️**) · **Sergio Zamora** `MBK0WCr2LeS3A8lwstmh` · **Adam Goldberg** `Uw03zAAFGhmfDmndNF3i` |
| Missing vs SIP roster | **Janet Garcia (502)** not listed |
| Forwarding | empty |

### 1.4–1.6 Orphan / unnamed locals

| Number | SID | Inbound | Linked | Ring-all | Notes |
|---|---|---|---|---|---|
| `+14804667887` | `PN55138b10568bf07bd9b8862ce160a39f` | none | none | empty | Unnamed; added 2026-10-19 |
| `+14802848045` | `PNf8e423374a96607f75acde888e3affe5` | none | none | empty | Unnamed; added 2026-10-19 |
| `+14804273506` | `PNe6d17cee041d9275736113a5fee3c3e5` | none | none | empty | Unnamed; added 2026-10-19 |

### 1.7 `+16026994686` — Bridge # Showroom CCPatio Scottsdale

| Field | Value |
|---|---|
| Friendly name | `Bridge # Showroom CCPatio Scottsdale` |
| SID | `PN8c3d4cc12fe547f4b36613657da95653` |
| Inbound | **IVR → Multi-Device Call Routing** (same as main/TF) |
| Ring-all (also listed on number) | **Kian Salari** · **Heather Wilkinson** · **Mia G** · **Jasmine Salari** · **Paola Moreno** · **Alejandra Quijada** |
| IDs | `Zg9FgdIp1I1hlpw7R2Wr`, `GfEZgjdPkrGK2MmlKa9H`, `colDfS3CWfyjjoY8DYiW`, `BTIhnxDZpTQi4Rh3gngS`, `1uXqInCtIMqs0vjVsEcm`, `IIDnHhIaPMWAe5DZYxjJ` |
| Note | Showroom bridge **and** main/TF all share one IVR workflow — risk that bridge keypress tree is identical to public main line |

### Number pools
`19-number-pools.json` → **empty** (`pools=0`). Voice agents also have `numberPoolId=null`.

---

## 2. Staff — 31 Users (SIP Deskphone vs Others)

### 2.1 Known SIP deskphone roster (10) — expected extensions

| Ext | Person | User ID | Email | Role | Scopes | lcPhone assignment | Notes |
|---|---|---|---|---|---|---|---|
| 200 | Jasmine Salari | `BTIhnxDZpTQi4Rh3gngS` | jasmine@ccpatio.com | admin | 181 | key present, **empty string** | On showroom bridge ring-all |
| 201 | Mia G | `colDfS3CWfyjjoY8DYiW` | mia@ccpatio.com | admin (**agency** type) | 211 | empty string | Heavy convo assignee; agency flag odd for owner seat |
| 202 | Kian Salari | `Zg9FgdIp1I1hlpw7R2Wr` | kian@ccpatio.com | admin | 203 | empty string | Showroom ring-all |
| 203 | Heather Wilkinson | `GfEZgjdPkrGK2MmlKa9H` | Heather@CCPatio.com | user | 80 | empty string | Showroom ring-all; fewer scopes |
| 204 | Alejandra Quijada | `IIDnHhIaPMWAe5DZYxjJ` | alejandra@ccpatio.com | user | 170 | empty string | Showroom ring-all |
| 205 | Paola Moreno | `1uXqInCtIMqs0vjVsEcm` | paola@ccpatio.com | user | 171 | empty string | Showroom ring-all |
| 206 | Christian Lion | `tFih1zIm6EmmnhuSFMrp` | clion@ccpatio.com | admin | 180 | **`+16026930128`** | Only user with concrete lcPhone DID |
| 502 | Janet Garcia | `8anu7cmGMAUcwdPjU7It` | janet@ccpatio.com | user | 169 | empty string | **Not on Factory ring-all** |
| 503 | Ocean Salari | `he8U3qlyQdmWqC1MJVjQ` | ocean@ccpatio.com | admin | **0** | _(no lcPhone object useful)_ | On Factory ring-all but **zero scopes** |
| 504 | Sergio Zamora | `MBK0WCr2LeS3A8lwstmh` | sergio@ccpatio.com | admin | 183 | empty string | On Factory ring-all |

> **Deskphone (SIP) checkbox** cannot be proven via this API — Phase 2 UI check on Call & voicemail tab still required for factory users.

### 2.2 Remaining 21 accounts (ops / sales / agency / contractor / empty)

| Name | Email | Role/Type | Scopes | Flag |
|---|---|---|---|---|
| Abbey Lialin | Abbey@ccpatio.com | user/account | 65 | Staff |
| Adam Goldberg | adam@ccpatio.com | user/account | 171 | On **Factory ring-all** but not SIP roster |
| Angelica Rascon | angelica@ccpatio.com | user/account | 169 | Staff |
| Anthony LaPaglia | anthony@ccpatio.com | user/account | 103 | Staff |
| Benito De La Rosa | benito@ccpatio.com | user/account | 174 | Staff (+ personal calendar) |
| Braulio Santos | braulio@ccpatio.com | user/account | 176 | Staff |
| Bryan Bohen | bryan@ccpatio.com | user/account | 174 | Staff |
| Cedric Primeview | christine@primeview.com | **admin/agency** | 194 | Agency; **name/email mismatch** (Cedric vs christine@) |
| Columbus Ames | lee@ccpatio.com | user/account | 176 | Email alias `lee@`; personal calendar |
| Fernanda Zamora | andreaz@ccpatio.com | user/account | 178 | Email alias andreaz@ |
| Haroon Primeview | haroon@primeview.com | admin/account | 185 | Agency |
| Jazelle Diaz | jazelle@ccpatio.com | user/account | 170 | Staff |
| Jester Primeview | jester@primeview.com | user/account | 167 | Agency (+ personal calendar) |
| Liesl Sicz | liesl@ccpatio.com | admin/account | **0** | Empty seat / disabled perms |
| Michael Smith | mike@echelontechs.com | admin/account | **0** | Contractor/vendor; lcPhone key present empty |
| Miguel Primeview | miguel@primeview.com | user/account | 73 | Agency |
| Peter Primeview | peter@primeview.com | admin/account | **0** | Agency empty + personal calendar |
| Robert Gutierrez | rjg.cal@gmail.com | **admin/agency** | 236 | External Gmail agency admin — highest scopes |
| Sara Salari | sara@ccpatio.com | admin/account | 106 | Family/admin |
| Service Team | service@ccpatio.com | user/account | 171 | Shared mailbox-style user |
| Ven Primeview | ven@primeview.com | admin/account | **0** | Agency empty + personal calendar |

**Duplicates / hygiene flags**
- Cedric Primeview ↔ christine@primeview.com naming mismatch  
- Multiple Primeview personal calendars for people **not** in current 31-user answer list (Allison Simmons, Benjamin Annenberg, Christine, Janfred, Janine, Johan Morales, Pipz, Kelvin Benitez) → leftover calendar ownership  
- `Service Team` shared login pattern  
- Ocean / Liesl / Michael / Peter / Ven = **0 scopes**

---

## 3. Workflows — 47 (31 published / 16 draft)

### 3.1 Inbound Call / IVR (published) — **must UI-inspect**

| Name | ID | URL |
|---|---|---|
| **Multi-Device Call Routing** | `9ee5d2f1-b407-4a45-bb57-837c453dd356` | https://app.gohighlevel.com/v2/location/5N8TZzI6eW96vKo0ffED/automation/workflows/9ee5d2f1-b407-4a45-bb57-837c453dd356 |
| Social Media Incoming call | `ba8e6d6e-ec95-479d-9745-f41f83e622fc` | https://app.gohighlevel.com/v2/location/5N8TZzI6eW96vKo0ffED/automation/workflows/ba8e6d6e-ec95-479d-9745-f41f83e622fc |
| Streaming Incoming call | `39ac1353-2456-4de2-bd8d-4ef7ce570173` | https://app.gohighlevel.com/v2/location/5N8TZzI6eW96vKo0ffED/automation/workflows/39ac1353-2456-4de2-bd8d-4ef7ce570173 |
| TV Commercial Incoming call | `3c3b7a02-f5f0-4b09-a67f-ab8703fabb0b` | https://app.gohighlevel.com/v2/location/5N8TZzI6eW96vKo0ffED/automation/workflows/3c3b7a02-f5f0-4b09-a67f-ab8703fabb0b |

**Linked to live DIDs:** Multi-Device Call Routing ← `+14809494500`, `+18336906088`, `+16026994686`.

### 3.2 Published workflows with **A2P/SMS risk** (14) — Campaign still “Yet to Start”

1. CA - Finish Selection — Reminders (Email+SMS) — `33d95a05-9152-4bc8-974d-f9e279581a71`  
2. CA - On-Site — Reminders (Email+SMS) — `ccc54aa8-9c0e-497c-8e59-1234746aa949`  
3. CA - Proposal — Reminders (Email+SMS) — `aa1a19a5-79da-439b-bba9-982b80787b24`  
4. CA - Virtual Proposal — Reminders (Email+SMS) — `02e79250-0e7f-42c5-9687-a06c46a1390a`  
5. Customer Pick-up - Reminders — `e0400f50-fe73-4e38-b90e-04d8913046d3`  
6. Delivery Calendar - Reminders — `0ca2f92f-e711-4965-8a76-ec7e2e692075`  
7. Finish Selection — Reminders (Email+SMS) — `5aaa1a64-7c18-4c27-a6f1-68839918d6f8`  
8. General Contact Us - Lead Notification 10162025 — `1013fbfe-4275-4edb-9dab-f1210d3486f5`  
9. New Lead Notification Automation 9242025 — `a0ac8dcd-0347-4262-95b7-ed50c6598bb7`  
10. On-Site — Reminders (Email+SMS) — `984fbc5e-4801-4590-a32b-c2e8e32a1cef`  
11. Opportunity Status: Won - Message sendout - AZ — `39282e68-8fcf-4582-b88f-692cbf5b75d2`  
12. Pickup Calendar - Reminders — `48a7edaf-f44b-49ac-b977-89e1ffeea768`  
13. Proposal — Reminders (Email+SMS) — `c5452c57-3330-4cde-a0e3-15a121cd8d5d`  
14. Virtual Proposal — Reminders (Email+SMS) — `4a96e84c-02f6-4cf2-b551-4facb939d9f8`  

**Mitigation until A2P Campaign live:** force these to **email-only** or send SMS **only from toll-free** (already mostly TF in sample), complete 10DLC campaign, then re-enable local SMS.

### 3.3 All workflows by status

**Published (31):** Arizona Landing Page Lead · CA reminder set (4) · California Landing Page Lead · Customer Pick-up Reminders · Delivery Calendar Reminders · Facebook Lead Form Automation 10082025 · Finish Selection Reminders · General Contact Us · General Contact Us Lead Notification · Global - Strip Warranty Revenue · IF Lead Submitted MOVE TO New/Uncontacted · Multi-Device Call Routing · New Lead Notification · On-Site Reminders · Opportunity Won Message AZ · Phone Call Conversion Event · Pickup Calendar Reminders · Populate Opportunity Sources · Proposal Reminders · Pull Delivery Address from Opportunity · Send Closed Deals to Google · Send Closed Deals to Meta v2 · Social/Streaming/TV Incoming call (3) · Trade Partnership Applications · Update contact attribution · Virtual Proposal Reminders  

**Draft (16):** Facebook Messenger Auto-Reply · Global - Block Warranty Conversions · Global - Warranty Value Reset · Invoice Due Date · Invoice Paid · Manufacturing Backlog Calculator · New Workflow ×4 · Opportunity Won Message CA · Segmentation – Distributor · Send Closed Deals to Meta (v1) · Shipment In Transit Email · Test On-Site Reminders · Trade Message Filter  

### 3.4 Functional buckets (name-based)

| Bucket | Approx count | Notes |
|---|---|---|
| Inbound Call/IVR | 4 | One shared DID router + 3 attribution call lines |
| Missed Call | 0 named | **Gap** — no dedicated missed-call concierge workflow published |
| SMS/A2P risk | 14+ published | See §3.2 |
| Lead Intake | ~8 | Landing pages, FB, contact us, trade |
| Pipeline/Order | ~14 | Won sendout, warranty, closed deals, delivery address |
| Calendar/Appointment | ~12 | Reminder family AZ/CA |
| Middleware/Webhook | ~6 | Meta/Google CAPI, phone conversion, warranty strip |

---

## 4. Pipelines (8) — Ordered Stages

1. **Scottsdale Leads** `H5lHuXVpTwXLCAtDEkIA`  
   New/Uncontacted → Contacted/No Response → Interested/Needs Follow Up → Nurture/Needs Follow Up → Website Order Form  

2. **Solana Beach Leads** `r4IPrhZ7aSTyaqWEPJrf`  
   Mirror of Scottsdale Leads (parallel CA lead board)  

3. **Manufacturing** `ZMhyCOpo9M8KxRhaoteN` (12 stages)  
   Order Intake → Updated FO → Order Prep → Purchasing → Receiving → Order Paused → Collect Payment → Schedule Delivery → Delivery Scheduled → Production in Progress → Ready for Delivery → Delivered/Rejected  

4. **Scottsdale \| Sales** `hu9VUgAxItleNsiZRIYn` (9)  
   On-Site → Sketchup Needed → Sketchup Done → Proposal Given → Finalize Finishes → Produce FO → Client Approval/Transfer Mfg → Manager QC → Delivered  

5. **Solana Beach \| Sales** `PaPMUtPGBD9ZQMNNNDt3` (9)  
   Similar but naming less coded; ends with Delivered + **Lost** (Scottsdale board uses Manager QC instead of Lost — **stage asymmetry**)  

6. **Trade** `qLYOVUkHqk4cJZz6Uitv`  
   Application Submitted → Approved → Declined  

7. **Warranty Claims** `hYaub2RFeFkmc9ZKdvc0` (11)  
   Discovery → … → Claim Closed → Manager QC  

8. **E-Commerce Orders** `giqIsZSikcQwcZ5y1CId`  
   New/Processing → **In Production / Katana** → Ready to Ship / LTL → Completed/Delivered → Cancelled/Refunded  
   **Only explicit Katana middleware touchpoint in GHL schema.**

---

## 5. Calendars (25) + Groups (3)

### Groups
| Group | ID | Active | Purpose |
|---|---|---|---|
| AZ - Consultation Calendars | `x8RCv7ce1oKHHX0Dmiqv` | ✅ | Onsite / Proposal / Finish Selection |
| CA - Consultation Calendars | `RL7vNdXriPcVuqyxnDHE` | ✅ | CA trio |
| Delivery/Pickup | `HeNzDXEiErxU9jMYesk9` | ✅ | Delivery + Pickup + Customer Pick-up |

### Active operational calendars
- On-site Calendar `WFr307dIUOUZoJ6Jw9QI` (round_robin)  
- Proposal - Showroom Visit `zAAUdqZ2WJAAAPrHohZF`  
- Finish Selection - Showroom Visit `5HM0vgIsKrFLsqcD13z6`  
- Virtual Proposal - AZ `VbKDTzbqVomxkUYqDyYl`  
- CA mirrors: On-site / Proposal / Finish / Virtual Proposal - CA  
- Delivery `VhdFYcNJLnNoENFuBbop` · Pickup `6pg5pU1VbdpgIK4AnK2S` · Customer Pick-up `DsUMXKSyutMF1GJT1Ue4`  

### Inactive / duplicate / waste
| Calendar | ID | Issue |
|---|---|---|
| `[old; do not use/delete; backup]On-site Calendar` | `lMIAw31MhuimrQooopd5` | **isActive=false** but still in AZ group |
| Kelvin Benitez's Personal Calendar | `2KufaF0F2Hi9FRllF7WV` | **isActive=false** ex-staff |
| ~9 Primeview / ex-staff personal calendars | various | Clutter; bookable noise if exposed |
| Pickup vs Customer Pick-up | two collectives | Possible duplicate purpose — confirm with ops |

---

## 6. Schema Assets

### Custom values (4) — **secrets present**
- FB Conversion API Access Token _(REDACTED in this report — rotate if exposed)_  
- FB Pixel ID `333128549097836`  
- GA4 Measurement ID `G-4WCTGTT658`  
- GA4 API Secret _(REDACTED)_  

### Custom fields (69)
All `model=contact`. Types: TEXT 40 · LARGE_TEXT 6 · NUMERICAL 6 · FILE_UPLOAD 5 · RADIO 5 · SINGLE_OPTIONS 4 · MULTIPLE_OPTIONS 2 · SIGNATURE 1.  
**No WooCommerce / Katana / QBO / Hub MDM field keys.** Closest ops fields: Delivery Address - Opportunity, TEMP\* migration leftovers, Salesforce SF Contacts/Customers/Leads, UTM/Ad IDs, trade application fields.

### Tags (52)
Includes marketing (`arizona/california landing page lead`, luxury-mail series), ops (`proposal_given`, `payment_N_added`, `delivery_scheduled`, `sketchup_needed`), suppressions (`donotemail`, `won - don't message`), channel (`tv commercial`, `streaming`, `social media`), and junk timestamp tags (`24_jan_2024_…`).

### Forms (26) / Surveys (1) / Funnels-Websites (7) / Email builders (10) / SMS+Email templates (5)
- Survey: Trade Application `QgIYH4yIu4F65OXLZqX9`  
- Funnels: Free On-Site Consultation (+CA), CA landing page, Trade Applications  
- Websites: Hotel, CC PATIO FURNITURE (**0 steps** empty husk), CC PATIO VERS 2025  
- Many forms still named `Form 0/16/23/24/26` — hygiene debt  

### Custom objects (3) — all SYSTEM_DEFINED
| Key | Label | Middleware? |
|---|---|---|
| `business` | Company/Companies | No |
| `opportunity` | Opportunity | No |
| `contact` | Contact | No |

**No custom object for Hub catalog, Woo order, Katana MO, or QBO invoice.**

---

## 7. Conversations Sample (20) + Voice AI

### Channel / caller ID patterns
| Channel account | Count in sample | Role |
|---|---|---|
| `+18336906088` | 13 | Primary **outbound SMS** identity |
| `+14809494500` | 4 | Inbound **voice** to main |
| `mia@ccpatio.com` / `mia@lc.ccpatio.com` / `delivery@ccpatio.com` | 1 each | Email paths |

- lastMessageType: SMS 12 · CALL 4 · EMAIL 4  
- Direction: outbound 11 · inbound 9  
- Call statuses observed: `completed` (no failed/busy/no-answer in this slice)  
- No SMS delivery-error strings in lastMessageBody for this sample  
- Heavy automation (`lastOutboundMessageAction=automated`) from Mia-assigned threads  
- Tag `couldn't find caller name` on one inbound call — CNAM/lookup gap  

### Voice AI — My Agent 207 (`68af5081aedb66ba321d5418`)
- businessName CC Patio · language en-US · voiceId `g6xIsTj2HwM6VR4iXFCw`  
- welcome: “Hey, you have reached CC Patio…”  
- maxCallDuration **300s** · responsiveness 1 · idle reminder 4s  
- **inboundNumbers=[] · numberPoolId=null · actions=[] · agentWorkingHours=[] · callEndWorkflowIds=[]**  
- Prompt: generic contact-info gatherer; no tools  
- Goals API: 404  

### Voice AI — My Agent 496 (`6911337bbb60a552781c99c3`)
- Near-clone of 207 (same welcome/prompt pattern)  
- Also **unbound**, no actions, no hours  
- Duplicate agent = wasted / confusing  

### Conversation AI
Retries (`/conversation-ai/agents` and `/search`, Versions 2021-04-15 / 2021-07-28 / v3) → **404 or 422**. Not available to this PIT.

---

## 8. Fanvil / LAN

- Prior HTTP sweep `192.168.0.0/24`: **0 Fanvil**  
- `arp -a` OUI filter `0c-38-3e|40-f0-10`: **no matches**  
- Conclusion: phones either offline, different subnet/VLAN, different OUI firmware, or not on this Wi-Fi segment. On-site switch/VLAN scan still required.

---

## 9. Phase 2 UI Status

**Playwright browser tabs: none / not logged into GHL.** No Save/Apply clicks attempted.  

**Still need visual inspection (read-only):**
1. https://app.gohighlevel.com/v2/location/5N8TZzI6eW96vKo0ffED/automation/workflows/9ee5d2f1-b407-4a45-bb57-837c453dd356 — Multi-Device Call Routing (primary)  
2. https://app.gohighlevel.com/v2/location/5N8TZzI6eW96vKo0ffED/automation/workflows/ba8e6d6e-ec95-479d-9745-f41f83e622fc  
3. https://app.gohighlevel.com/v2/location/5N8TZzI6eW96vKo0ffED/automation/workflows/39ac1353-2456-4de2-bd8d-4ef7ce570173  
4. https://app.gohighlevel.com/v2/location/5N8TZzI6eW96vKo0ffED/automation/workflows/3c3b7a02-f5f0-4b09-a67f-ab8703fabb0b  
5. Settings → Users → Call & voicemail → Deskphone (SIP) for Christian, Janet, Ocean, Sergio  

---

## 10. Misconfigurations / Conflicts / Wasted Cost

1. A2P Campaign not started vs 14 live SMS workflows  
2. Three idle unnamed DIDs (likely recurring Twilio/LC cost)  
3. Two unused Voice AI agents  
4. Ocean on factory ring-all with **0 scopes**  
5. Janet (factory SIP 502) missing from factory ring-all; Adam included instead  
6. Showroom bridge DID shares **identical IVR workflow ID** with public main + TF — may not be a true “bridge”  
7. Empty website funnel `CC PATIO FURNITURE` (0 steps)  
8. Backup on-site calendar still attached to AZ group  
9. Agency/contractor seats with admin + high scopes (Robert Gmail, Cedric/Christine mismatch)  
10. Custom value store holds long-lived FB/GA secrets in plaintext API  
11. Scottsdale vs Solana Sales stage asymmetry (Lost vs Manager QC)  
12. No missed-call SMS/AI concierge workflow published  

---

## 11. High-ROI Features to Activate

1. Finish **A2P 10DLC Campaign** (brand already approved)  
2. Rebuild **Multi-Device Call Routing** into clear Showroom vs Factory trees with SIP Call Connect  
3. Bind **one** Voice AI agent to after-hours / missed-call only; delete the clone  
4. Release or purpose the 3 orphan DIDs  
5. Fix factory ring-all membership + Ocean scopes + Janet inclusion  
6. Standardize outbound caller ID policy (TF for SMS OK; voice CNAM on `+14809494500`)  
7. Add dedicated **Missed Call → SMS + task** workflow (post-A2P)  
8. Calendar hygiene: archive inactive + orphan personal calendars  
9. Align CA/AZ sales pipeline stages  
10. Keep Hub/Woo/Katana/QBO **out of GHL custom objects** (correct) — use Manufacturing + E-com pipelines as status mirrors only  

---

## 12. Single-Pass Execution Plan

### (a) REST API scriptable (still GET-proofed first; mutations only after explicit go-ahead)
- Enumerate / patch number friendly names for orphan DIDs  
- Re-read users after scope fixes  
- Export workflow metadata; cannot edit IVR steps via current public workflow list API  
- Rotate custom values secrets after exposure  

### (b) GHL UI-only
- Edit Multi-Device Call Routing steps (Gather Input, audio, Connect Call, SIP targets, timeouts, fallbacks)  
- Split showroom-bridge vs public IVR if desired  
- User → Call & voicemail → enable Deskphone (SIP) + extensions 200–206 / 502–504  
- Fix factory ring-all membership  
- Pause or email-only the 14 SMS workflows until A2P campaign live  
- Delete/disable Voice Agent 496; configure 207 properly **or** delete both until ready  
- Archive junk calendars/forms/empty website  

### (c) On-site Fanvil provisioning
- Confirm VLAN/subnet for deskphones (not on `192.168.0.0/24` Wi-Fi)  
- Provision to `ccpatio.sip.ashburn.twilio.com` with extensions mapping above  
- Change default `admin:admin`; set BLF/transfer to factory 206/502–504  
- Verify SIP registration in Twilio / LC Phone  

### (d) LC Phone Support backend tickets
- Confirm SHAKEN/STIR + CNAM attachment of approved Trust Center SIDs to all 7 numbers  
- Monthly usage / recording / whisper / Call Connect flags not in PIT response — ask Support for number-level feature dump  
- A2P Campaign submission assistance (“Yet to Start”)  
- Clarify whether showroom bridge should share IVR with main line  
- Number-pool guidance if Voice AI / multi-number outbound needed  

---

## Appendix A — ID Quick Index

- Location: `5N8TZzI6eW96vKo0ffED`  
- Primary IVR workflow: `9ee5d2f1-b407-4a45-bb57-837c453dd356`  
- Voice agents: `68af5081aedb66ba321d5418` (207), `6911337bbb60a552781c99c3` (496)  
- Intermediate parse artifacts in same folder: `_phones-mapped.json`, `_users-mapped.json`, `_workflows-mapped.json`, `_pipelines-mapped.json`, `_calendars-mapped.json`, `_conversations-mapped.json`

---

*End of Master Audit. Companion narrative: `CCPATIO-TEAM-BLUEPRINT.md`.*

