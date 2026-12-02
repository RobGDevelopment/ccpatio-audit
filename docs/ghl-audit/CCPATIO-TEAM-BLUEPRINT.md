# CC Patio Phone & Messaging Blueprint
### Plain-English guide for Mia · Hamid · Kian · Christian

**Date:** 2026-12-02 09:20 -07:00  
**Purpose:** Decide once, program once. No jargon. This is how calls, texts, showroom↔factory transfers, and optional AI should work for CC Patio.

---

## 1. The big picture (one minute)

Customers reach CC Patio on a few phone numbers. Some numbers are for the **Scottsdale showroom**, one is for the **factory**, and one toll-free number is used a lot for **texts**.

Today, the main showroom numbers all send callers into the **same automated greeting menu** (“Multi-Device Call Routing”). The factory number rings Christian (and a few others) more directly.

Your Fanvil desk phones (extensions 200–206 showroom, 502–504 factory) should act like regular office phones on the CC Patio phone system (ccpatio.sip.ashburn.twilio.com). We did **not** see those phones on the Wi‑Fi network we scanned from this laptop — they are probably on a different office network cable/VLAN.

**Texts:** Many appointment reminders and “we won the deal” messages are set to send by text. Your business brand for texting is **approved**, but the actual **texting campaign paperwork is still “Yet to Start.”** Until that is finished, mass texts can be filtered or blocked by carriers — especially from regular local 480/602 numbers.

---

## 2. Your phone numbers (what each one is for)

| Number | What it is today | What we recommend it become |
|---|---|---|
| **(480) 949-4500** | Main CC Patio number. Default. Calls go to the shared greeting menu. | Keep as **#1 public voice number**. Show “CC Patio” on caller ID. |
| **(833) 690-6088** | Toll-free. Same greeting menu as main. Also used for **most outbound texts** in our sample. | Keep as **primary texting / national number**. Good for SMS until/while 10DLC finishes. |
| **(602) 699-4686** | Labeled “Bridge # Showroom.” Also uses the **same** greeting menu as the main line, and is set to ring Kian, Heather, Mia, Jasmine, Paola, Alejandra. | Decide: true **showroom bridge** (rings floor phones / transfers) **or** retire if redundant. |
| **(602) 693-0128** | Factory Center. Rings **Christian**, plus Ocean, Sergio, and Adam. | Keep as **factory line**. Ring Christian + Janet + Sergio + Ocean (once permissions are fixed). |
| **(480) 466-7887** · **(480) 284-8045** · **(480) 427-3506** | Three extra local numbers with **no greeting, no owner, no ring group**. | Either assign a clear job (tracking ads, fax-replacement, etc.) or **turn them off** to stop paying for idle lines. |

---

## 3. Who sits where on the phones (desk extensions)

### Showroom (Scottsdale)
| Ext | Person | Role on the floor |
|---|---|---|
| 200 | Jasmine | Showroom |
| 201 | Mia | Leadership / sales ops |
| 202 | Kian | Leadership / sales |
| 203 | Heather | Sales |
| 204 | Alejandra | Sales |
| 205 | Paola | Sales |

### Factory
| Ext | Person | Role |
|---|---|---|
| 206 | Christian | Factory lead (already tied to Factory Center number in software) |
| 502 | Janet | Factory — **not currently on the factory ring list** (should be) |
| 503 | Ocean | Factory — currently on the ring list but **account permissions are empty** (cannot work the phone app properly until fixed) |
| 504 | Sergio | Factory |

**Odd one out:** Adam Goldberg is on the factory ring list but is not on the desk-phone extension list. Team should confirm if that is intentional.

---

## 4. How a customer call should feel (target experience)

### Daytime — Showroom / main line
1. Short branded greeting: “Thanks for calling CC Patio…”  
2. Simple choices, for example:  
   - **1** Sales / showroom  
   - **2** Factory / order status  
   - **3** Existing appointment / delivery  
3. Sales choice rings the **showroom group** (desk phones 200–205). If nobody answers in ~20–30 seconds → voicemail **or** text-back (“We missed you — reply and we’ll call right back”).  
4. Factory choice **transfers to factory group** (206 / 502–504), not to a random mobile.

### Daytime — Factory line
- Rings factory desks first.  
- Option to transfer **to showroom** when a customer needs design/sales help.

### After hours
- Clear after-hours message.  
- Optional: one AI greeter that **only** takes name, number, and reason — then texts the team.  
- Do **not** leave two half-built AI agents live (you currently have two unused copies: “My Agent 207” and “My Agent 496”).

### Transfers showroom ↔ factory
- One-button transfer on Fanvil phones between showroom and factory extensions.  
- Same behavior inside the HighLevel softphone for people working from laptop.

---

## 5. How texts work (and why A2P matters)

**What you have working already**
- Appointment reminder workflows for on-site, proposal, finish selection, delivery, pickup (Arizona and California versions).  
- New-lead notifications.  
- “Won deal” message for Arizona.

**What’s risky right now**
- Those reminder/notification workflows are **published** and many say Email+SMS.  
- Your texting **campaign** is not started yet.  
- In practice, recent texts we sampled mostly went out from the **toll-free (833)** number — which is safer short-term — while voice still comes in on **(480) 949-4500**.

**Team rule until campaign is live**
1. Prefer **email** for long reminders.  
2. If you must text, prefer the **(833)** number.  
3. Finish the A2P campaign paperwork this week.  
4. Then turn local-number SMS back on with confidence.

---

## 6. Sales & delivery pipelines (how phones connect to the boards)

You already have clear boards — keep using them; phones should support them, not replace them.

| Board | What it’s for |
|---|---|
| Scottsdale Leads / Solana Beach Leads | New inquiries before a consult |
| Scottsdale Sales / Solana Beach Sales | Consult → sketch → proposal → finishes → factory handoff |
| Manufacturing | Factory order through delivery |
| E-Commerce Orders | Website orders (includes a stage literally named **Katana**) |
| Trade | Partner applications |
| Warranty Claims | Service |

**Small inconsistency to fix later:** Scottsdale Sales ends in Manager QC / Delivered; Solana Beach Sales has a **Lost** stage instead. Align naming so reporting matches.

Calendars already exist for AZ consults, CA consults, and Delivery/Pickup. Clean out old “do not use” and leftover personal calendars so the wrong ones never get booked.

---

## 7. What each upgrade does for the business

| Upgrade | Helps sales | Helps factory / delivery |
|---|---|---|
| Clean main-menu + showroom ring group | Fewer missed showroom calls; faster first answer | Fewer “wrong department” interruptions |
| Real showroom→factory transfer | Sales can pull status without hanging up | Factory can warm-transfer design questions back |
| Fix factory ring list (add Janet, fix Ocean) | Customers with production questions get a human | Desk phones + app actually ring the right people |
| Finish A2P text campaign | Reminders/texts deliver; fewer “I never got your text” | Delivery / pickup reminders land on time |
| One after-hours / missed-call helper | Leads captured at night | Less voicemail black hole |
| Remove idle phone numbers | Lower monthly waste | Less confusion about “which number is real” |
| Delete unused AI clone; configure one or none | Clear customer experience | No mystery bots answering factory lines |

---

## 8. Decisions we need from the team (checklist)

Check each box together — then we program **once**.

### A. Numbers
- [ ] Keep **(480) 949-4500** as the public main voice number?  
- [ ] Keep **(833) 690-6088** as the primary texting number?  
- [ ] Is **(602) 699-4686** a real showroom bridge we keep, or should it be retired?  
- [ ] Confirm factory number stays **(602) 693-0128**.  
- [ ] For the three idle 480 numbers: **assign a job** or **cancel**.

### B. Who rings
- [ ] Showroom ring group = Jasmine, Mia, Kian, Heather, Alejandra, Paola (add/remove names): _______________  
- [ ] Factory ring group = Christian, Janet, Ocean, Sergio (confirm Adam yes/no): _______________  
- [ ] Ring time before voicemail / text-back: ______ seconds  

### C. Greeting menu
- [ ] Approve menu options (Sales / Factory / Delivery — or write your own): _______________  
- [ ] After-hours: voicemail only · text-back · AI greeter (pick one)  

### D. Texting
- [ ] Commit to finishing A2P Campaign this week (owner: __________)  
- [ ] Until live: email-only for reminders? or toll-free SMS OK?  
- [ ] “Won deal” texts: keep AZ only, add CA, or pause?  

### E. Desk phones
- [ ] Confirm phones are on which network/VLAN (not guest Wi‑Fi): _______________  
- [ ] Who will sit at each extension on day one (any swaps)?  
- [ ] Default phone admin password will be changed on-site (yes/no)  

### F. AI
- [ ] Keep **one** missed-call/after-hours agent, or **none** for now?  
- [ ] AI is **never** allowed to quote price / promise dates (confirm)  

### G. Housekeeping permissions
- [ ] Fix Ocean’s permissions  
- [ ] Review agency logins (Primeview, Echelon, external Gmail admin) — who stays?  
- [ ] Archive old calendars / empty website / “Form 16/23/24” clutter?  

---

## 9. What we still need to look at on-screen (read-only)

We could not open HighLevel in the browser this session. When someone is logged in, open these and **do not click Save** — just screenshot / note the steps:

1. Main greeting menu (this is the one tied to your live numbers):  
   https://app.gohighlevel.com/v2/location/5N8TZzI6eW96vKo0ffED/automation/workflows/9ee5d2f1-b407-4a45-bb57-837c453dd356  
2. User settings → Call & voicemail → confirm **Deskphone (SIP)** for Christian, Janet, Ocean, Sergio.  
3. Trust Center → finish **A2P Campaign** (brand is already approved).

---

## 10. Suggested order of work (one pass)

1. Team fills the checklist in §8 (30–45 minutes meeting).  
2. Finish A2P Campaign + pause risky SMS if needed.  
3. Fix people/permissions/ring lists.  
4. Rebuild one clear call menu + transfers.  
5. On-site Fanvil register to SIP + test showroom↔factory.  
6. Only then: optional missed-call AI.  
7. Cancel idle numbers once replacements are proven.

---

## 11. One-sentence north star

**Every customer call or text should hit a named CC Patio person or a clear next step — never a dead number, never a broken permission, and never a surprise bot — while showroom and factory stay one warm transfer apart.**

---

*Technical detail & ID tables: see `CCPATIO-GHL-MASTER-AUDIT.md` in the same folder.*
