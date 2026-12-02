# Cursor Master Prompt: CC Patio `SetupGHL` Hub Q&A + Master GoHighLevel Build Plan

> **How to use this file:** Copy everything inside the prompt block below (or attach this `.md` file directly in Cursor Agent chat once your active `phase.lock` clears) to have Cursor generate:
> 1. **`CCPATIO-GHL-MASTER-BUILD-PLAN.md`** — A complete, step-by-step review and approval blueprint covering every GoHighLevel API script, UI action, Fanvil V64 provisioning table, A2P 10DLC step, and LC Phone Support ticket (**strictly planning + dry-run mode — zero live mutations until approved**).
> 2. **The `SetupGHL` Hub Q&A Architecture / Page Spec** — Ready to deploy inside the CC Patio Hub so Mia Gutierrez and leadership can confirm team preferences and select optional GoHighLevel features in plain business English.

---

## COPY-PASTE CURSOR AGENT PROMPT

```text
ROLE & EXECUTION SAFETY GATE (CRITICAL):
You are acting as Lead Systems & Telecom Architect for CC Patio.
1. ZERO LIVE GHL MUTATIONS RIGHT NOW: Do NOT execute any POST, PUT, PATCH, or DELETE calls against `services.leadconnectorhq.com`, and do NOT click Save/Apply/Delete in GoHighLevel or Fanvil web portals during this step.
2. DELIVERABLE GOAL: Cross-reference our existing read-only audit snapshot in `$env:TEMP\ccpatio-ghl-audit-run\ccpatio-ghl-audit` (`CCPATIO-GHL-MASTER-AUDIT.md` and JSON dumps) with all locked stakeholder decisions below, and generate a single, comprehensive, reviewable build plan saved to `./CCPATIO-GHL-MASTER-BUILD-PLAN.md` (or `$env:TEMP\ccpatio-ghl-audit-run\ccpatio-ghl-audit\CCPATIO-GHL-MASTER-BUILD-PLAN.md` if `phase.lock` is active in the repo), PLUS scaffold/plan the `SetupGHL` interactive Hub Q&A page for Mia.

====================================================================
EMBEDDED CREDENTIALS, SIDS & VERIFIED SYSTEM INVENTORY
====================================================================
- GHL Location Name: CC Patio (Scottsdale, AZ · America/Phoenix)
- Verified LocationId: `5N8TZzI6eW96vKo0ffED` (capital `I`)
- GHL Private Integration Token (Bearer): `pit-us-47e6d93a-7e3d-4388-bbe7-e89041834b22` (rotate/revoke ONLY after final cutover execution is complete)
- Protected System Architect Admin (NEVER remove/downgrade during cleanup): `Robert Gutierrez` (`rjg.cal@gmail.com`)
- SIP Registrar Domain: `ccpatio.sip.ashburn.twilio.com` (Port `5060` UDP/TCP, Registration Expiration `120s`, Realm blank)
- Audit Snapshot Path: `$env:TEMP\ccpatio-ghl-audit-run\ccpatio-ghl-audit`

APPROVED TRUST CENTER BUNDLE SIDS (For Single Batched LC Support Ticket AFTER Mia's Q&A):
- Business Profile SID: `BU171f49aba0ccee9ea6f509d3220d5dc7`
- SHAKEN/STIR SID: `BUdce4e88bbe80dcf6f1fd61c1508d9aa3`
- CNAM (Voice) SID: `BU027e782ae99107f4914f4d64622ca611` (Approved Display Name: `CC Patio`)
- Voice Integrity SID: `BUb6bcdd0e43344d1b1bc0021f89c250a2`
- A2P 10DLC Status: Brand = `Approved` | Campaign = `Yet to Start` (Manual UI submission required due to $15 TCR carrier vetting fee)

ALL 7 PHONE NUMBERS — KEEP 100% OF NUMBERS (DELETE / RELEASE ZERO NUMBERS):
1. `+1 480-949-4500` (`PNb7378ccde1de451a4196aa1d0fb03b71`) — Main Scottsdale Showroom & Company Default Outbound Number (Ported from Cox; currently `bundleSid: null`, causing missing outbound "CC Patio" CNAM).
2. `+1 602-693-0128` (`PN67882580175231a44d676c255f65e925`) — Phoenix Factory Center (`Factory Center`).
3. `+1 833-690-6088` (`PNa653db376e896b2186173ab308f91392`) — Verified CC Patio Toll-Free (`CC Patio`); primary safe SMS sender while local A2P 10DLC campaign awaits approval.
4. `+1 602-699-4686` (`PN8c3d4cc12fe547f4b36613657da95653`) — KEEP ACTIVE! Do NOT release or delete. Rename Friendly Name from `Bridge # Showroom CCPatio Scottsdale` to `Showroom Secondary / Legacy Callback` and keep routing to Scottsdale Showroom so returning callers never hit a dead number, while ensuring outbound calls never auto-select it.
5. `+1 480-466-7887` (`PN55138b10568bf07bd9b8862ce160a39f`) — KEEP ACTIVE! Ported from Cox to reduce Cox bill; hold for future CC Patio use (verify against `TV Commercial`, `Streaming`, and `Social Media` incoming call workflows before relabeling).
6. `+1 480-284-8045` (`PNf8e423374a96607f75acde888e3affe5`) — KEEP ACTIVE! Ported from Cox; hold for future CC Patio use.
7. `+1 480-427-3506` (`PNe6d17cee041d9275736113a5fee3c3e5`) — KEEP ACTIVE! Ported from Cox; hold for future CC Patio use.

SIP DESKPHONE EXTENSION ROSTER (Fanvil V64 Handsets):
- Scottsdale Showroom: `200` Jasmine Salari (`BTIhnxDZpTQi4Rh3gngS`), `201` Mia G (`colDfS3CWfyjjoY8DYiW`), `202` Kian Salari (`Zg9FgdIp1I1hlpw7R2Wr`), `203` Heather Wilkinson (`GfEZgjdPkrGK2MmlKa9H`), `204` Alejandra Quijada (`IIDnHhIaPMWAe5DZYxjJ`), `205` Paola Moreno (`1uXqInCtIMqs0vjVsEcm`)
- Phoenix Factory: `206` Christian Lion (`tFih1zIm6EmmnhuSFMrp`), `502` Janet Garcia (`8anu7cmGMAUcwdPjU7It`), `503` Ocean Salari (`he8U3qlyQdmWqC1MJVjQ` — currently 0 permission scopes, MUST restore scopes), `504` Sergio Zamora (`MBK0WCr2LeS3A8lwstmh`)

====================================================================
LOCKED STAKEHOLDER DECISIONS (DO NOT CONTRADICT)
====================================================================
1. Main Line `(480) 949-4500` Inbound Behavior: Keep immediate simultaneous ring across all Scottsdale Showroom phones (via `Multi-Device Call Routing` `9ee5d2f1-b407-4a45-bb57-837c453dd356`, verified clean). NO "Press 1 / Press 2" IVR keypad tree.
2. Zero Call Blocking / Zero Pickup Prompts:
   - Enable `Allow private calls = ON` globally (`Voice -> Other Settings -> Inbound Calls`) so blocked/private customer numbers always ring through.
   - Disable `Call Connect = OFF` and `Whisper Message = OFF` on `+1 602-693-0128` (and inside any Connect Call workflow steps) so physical Fanvil handsets connect audio immediately upon lifting the receiver without pressing a digit.
   - Switch `Prefer forwarding calls to` from `Contact's Owner` to `Phone Number's Owner` on both `+1 480-949-4500` and `+1 602-693-0128` so repeat customers calling the Factory reach the Factory instead of bouncing back to a Scottsdale salesperson.
3. Unified Outbound Caller ID Name ("CC Patio"):
   - All lines should display `"CC Patio"` as the outbound CNAM name.
   - Keep `Local presence dialing = OFF` so secondary/bridge lines are never randomly chosen.
   - Hold the LC Phone Support backend ticket (`bundleSid` attachment for `PN...` SIDs + `freecallerregistry.com` + Apple Business Connect) until Mia completes `SetupGHL` so we submit ONE consolidated ticket covering all desired outbound numbers.
4. Call Recording, AI Transcription & Voicemail (Option A Selected):
   - Enable `Call Recording = ON` on `+1 480-949-4500` (with compliant recording notice) so CC Patio's active `Enable Call Transcription` setting generates automatic call transcripts and summaries in Conversations.
   - Set Global Incoming Call Timeout to `20 Sec` (`Voice -> Voicemail & Missed Call TextBack`) and configure **Option A: Custom CC Patio Voicemail Greeting** for unanswered/after-hours calls right now.
   - Leave unused Voice AI clones (`My Agent 207` `68af5081aedb66ba321d5418` and `My Agent 496` `6911337bbb60a552781c99c3`) unbound/disabled unless Mia opts into After-Hours AI in Phase 2 (and clean up the duplicate clone).
5. Fanvil Hardware & Transfer Architecture Reality:
   - NEVER specify `BLF` keys for Twilio/GHL SIP (unsupported; causes error icons). Always specify `Type: Memory Key`, `Subtype: Speed Dial`, `Line: <User>@SIP1`.
   - Clearly distinguish **One-Tap Blind Transfer** on Fanvil V64 (`Dsskey Transfer Mode = Blind Transfer`) vs. **Warm/Attended Consultation** (supported natively in GHL Web/Mobile softphone, or via `Hold -> Line 2 speed-dial check -> Blind Transfer` on physical Fanvil phones).
6. Factory Ring Group & Permissions Fix:
   - Restore standard staff permission scopes on `Ocean Salari` (`503`), add `Janet Garcia` (`502`) to `+1 602-693-0128` ring-all, verify `Deskphone (SIP)` is checked under `Users -> Call & voicemail` for Christian (`206`), Janet (`502`), Ocean (`503`), and Sergio (`504`), and ask Mia whether `Adam Goldberg` stays on Factory ring-all.

====================================================================
REQUIRED OUTPUT: GENERATE `CCPATIO-GHL-MASTER-BUILD-PLAN.md`
====================================================================
Write a clean, exhaustive, approval-ready Markdown document named `CCPATIO-GHL-MASTER-BUILD-PLAN.md` structured into these exact 8 sections:

### Section 1: Executive Summary & Cutover Sequencing
- Visual ASCII/Mermaid architecture diagram showing Inbound & Outbound Call/SMS flow across Scottsdale Showroom (`480-949-4500` + `602-699-4686`), Phoenix Factory (`602-693-0128`), Toll-Free SMS (`833-690-6088`), and the 3 Reserved Cox `480` DIDs (`466-7887`, `284-8045`, `427-3506`).
- Exact 5-Gate Execution Sequence:
  - Gate 1: Deploy `SetupGHL` Q&A in CC Patio Hub & capture Mia's answers + submit manual A2P 10DLC Campaign ($15 TCR vetting starts immediately).
  - Gate 2: Final 3-minute read-only visual check of `Multi-Device Call Routing` (`9ee5d2f1-b407-4a45-bb57-837c453dd356`) and the 3 ad call workflows (`ba8e6d6e...`, `39ac1353...`, `3c3b7a02...`).
  - Gate 3: Automated GHL API Batch Script + Targeted GHL UI Configuration Pass.
  - Gate 4: Batched LC Phone Support Backend Ticket + Free Caller Registry + Apple Business Connect.
  - Gate 5: Standardized Fanvil V64 Provisioning Pass (Showroom + Factory), Live End-to-End Test Matrix, & PIT Token Rotation.

### Section 2: `SetupGHL` Hub Q&A Module Specification (For Mia & Leadership)
- Full component/data specification to add `/setup-ghl` to the CC Patio Hub (Next.js + TypeScript + Tailwind + Supabase/JSON persistence) using **100% plain business language (zero telecom/API jargon)**:
  - **Part A (Locked Baseline Confirmation):** Main line rings all Scottsdale phones immediately, all 7 phone numbers kept, private callers allowed through, "CC Patio" Caller ID everywhere, Call Recording + Option A Custom Voicemail active.
  - **Part B (Operational Fine-Tuning Questions):**
    1. Showroom Ring Group (`200–205`): Confirm staff list + "Desk Phones Only" vs "Desk Phones + Mobile Apps".
    2. Factory Ring Group (`602-693-0128`): Confirm `206` Christian, `502` Janet, `503` Ocean, `504` Sergio + Yes/No on keeping `Adam Goldberg`.
    3. Factory Callback Number Behavior: Both show `"CC Patio"`—should customer callbacks to a Factory call dial `(480) 949-4500` (Main Showroom) or `(602) 693-0128` (Factory Direct)?
    4. Showroom <-> Factory Transfer Style: Instant One-Button Desk Phone Transfer vs. Hold & Check Privately First.
    5. Standardized 7 Side Buttons (`F1–F7`): Exact button order for Showroom desk phones and Factory desk phones.
    6. Labels/Future Roles for Kept Numbers: Confirm labels for `602-699-4686` (`Showroom Secondary / Legacy Callback`) and the 3 Cox `480` numbers (`466-7887`, `284-8045`, `427-3506`).
    7. Custom Voicemail Script Approval: Editable 15-second CC Patio greeting script + recording owner.
  - **Part C (Unused GHL Features Menu — `Turn On Now` | `Phase 2` | `Skip`):**
    - AI Call Summary Notes on Customer Timelines
    - Instant Missed-Call Text + Digital CC Patio Contact Card (`.vcf`)
    - Automated Google Review Requests on `Delivered` Stage (AZ & CA)
    - Text-to-Pay Deposit & Balance Links
    - Website Live Chat Lead Capture Bubble
    - After-Hours Message-Taking AI Receptionist (strictly no pricing/date promises)
    - `Opportunity Won` Celebration Message parity (AZ vs. CA)
  - **Part D (CRM Hygiene Sign-Off — Strictly Excluding `rjg.cal@gmail.com`):**
    - Restore Ocean Salari's (`503`) user permissions
    - Remove legacy VoIP vendor `mike@echelontechs.com` and review inactive Primeview seats
    - Archive `[old; do not use]` and ex-staff personal calendars
    - Align Scottsdale Sales (`Manager QC`) and Solana Beach Sales (`Lost`) final pipeline stages
  - Include the exact TypeScript JSON output schema (`SetupGhlDecisionPayload`) that Mia's form exports so our Phase 2 script can ingest it directly.

### Section 3: Automated GoHighLevel API Execution Plan (Dry-Run + Post-Approval Script Plan)
- List every change that CAN be automated via `services.leadconnectorhq.com` once approved (e.g., updating number Friendly Names so all 7 kept numbers are clearly labeled, restoring/updating user scopes/extensions where supported, creating Custom Values for vCard/config, cleaning tags/calendars, removing duplicate unused Voice AI clone `My Agent 496` if approved) with exact HTTP methods, endpoints, payloads, and rollback backups from our `%TEMP%` JSON snapshot.

### Section 4: GoHighLevel UI-Only Checklist (Exact Click-by-Click Table)
- Complete table of settings that GHL does NOT expose via public write API, grouped by screen so Rob can knock them out in one 12-minute session:
  - `Phone Numbers -> Edit Configuration` for `+1 480-949-4500`, `+1 602-693-0128`, `+1 602-699-4686`, `+1 833-690-6088`, and the 3 reserved `480` numbers.
  - `Voice -> Other Settings -> Inbound Calls` & `Outbound Calls`.
  - `Voice -> Voicemail & Missed Call TextBack -> Voicemail`.
  - `Users -> Call & voicemail` (`Deskphone (SIP)` + Ring All + IVR defaults for `200–206` and `502–504`).
  - Temporary SMS safeguard check on the 14 published Email+SMS reminder workflows (verifying Toll-Free `+1 833-690-6088` sender until 10DLC approves).

### Section 5: Manual A2P 10DLC Campaign Submission Runbook
- Exact copy-paste text for `Trust Center -> A2P Messaging (SMS) -> Create Campaign` (`Low Volume Mixed`, Campaign Description, Sample Messages #1 & #2 with `{{contact.first_name}}` and `STOP` compliance, Opt-In Flow Description, Opt-In Form/Screenshot checklist, and $15 vetting fee notice).

### Section 6: Consolidated LC Phone Support Ticket + Carrier Reputation Registration
- Ready-to-paste support ticket containing all `PN...` SIDs (including `+1 480-949-4500` `PNb7378ccde1de451a4196aa1d0fb03b71`, `+1 602-693-0128` `PN67882580175231a44d676c255f65e925`, `+1 602-699-4686` `PN8c3d4cc12fe547f4b36613657da95653`, and the 3 reserved `480` `PN...` SIDs) + all 4 approved `BU...` Trust Center SIDs.
- Step-by-step table for `freecallerregistry.com` (Hiya/First Orion/TNS) and `businessconnect.apple.com` (CC Patio Branded iPhone Caller ID + Logo).

### Section 7: Standardized Fanvil V64 Deskphone Provisioning Blueprint
- Complete per-extension configuration table (`200–206` and `502–504`) covering SIP credentials, TCP/local-port collision prevention (`5060`, `5062`, `5064` when multiple phones share a router), changing default `admin:admin` password, `Dsskey Transfer Mode`, and standardized `F1–F7` `Memory Key / Speed Dial` side-key templates for Scottsdale Showroom vs. Phoenix Factory.

### Section 8: Approval Sign-Off Checklist, Live QA Test Plan & Security Cleanup
- Pre-execution sign-off checkboxes for Rob & Mia.
- 10-point live call, transfer, private-number, voicemail, recording/transcription, and SMS test matrix.
- Post-cutover security checklist: revoking `pit-us-47e6d93a-7e3d-4388-bbe7-e89041834b22`, purging `%TEMP%\ccpatio-ghl-audit-run`, and rotating plaintext Meta CAPI / GA4 secrets in Custom Values if desired.
```