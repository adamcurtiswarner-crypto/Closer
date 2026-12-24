# App Store Metadata — Stoke

*Rewritten 2026-11-14 against the shipped app (build 75 + OTA `13263588`). Every
claim below was checked against code or production data; the "Verified" section
at the bottom records how. Paste-ready for App Store Connect except where a line
is marked BLOCKED.*

The previous draft (2026-11-07) described the app as it was before the Nov 11
restructure: 12 explore categories, a separate Hearth tab, a radar chart. All
three were replaced. It also pointed Apple at `stoke.llc/privacy.html`, which
**404s** — the extensionless `/privacy` is the live URL. That alone would have
failed review.

---

## App Name

Stoke: Couples Connection

## Subtitle (30 chars max)

One question a day, together

*(28/30 chars.)*

**v1.1 A/B test candidate:** Tend your relationship daily

## Description (4000 chars max)

One question a day. Both of you answer. Then you see what the other said.

Stoke is a daily ritual for couples who want to stay close — not through grand gestures, but through small, honest moments. Every day, you and your partner answer the same question, rate it from 1 to 10, and add a note. Your answers stay sealed until you both respond. Then they open together.

What happens next is the part that matters.

Stoke reads the two scores, not just the words. Score it high together and a deeper question follows. If either of you scores it low, a gentler repair question arrives the next day. If your scores land far apart, you get a question built around that gap — because the distance between two answers is usually the conversation worth having.

Over time, those answers build a picture of your relationship across 12 dimensions — communication, intimacy, affection, money, family, friends, fun, dreams, everyday life, conflict, appreciation, and growth. The Us view shows where you are close, where you differ, and which way things are moving. It is a mirror, not a report card.

There are no streaks. Nothing turns red if you miss a day. Skipping a question is a normal thing to do, and the app says so. Stoke is warm, quiet and direct, and it will never nag you about your own relationship.

What you get free, forever:
- A new question every day, sealed until you both answer
- Your first follow-up conversation
- Three questions a month to send your partner from the Explore library
- Reactions on every answer — Love, Spark, Smile, Moved
- This month's history, and the conversations waiting for the two of you

What Premium adds:
- Unlimited follow-up conversations — the deepener, the repair, the divergence question
- Your full history and score trends
- The Us view: your alignment map across all 12 dimensions, and how it moves
- Unlimited Explore questions to send
- One subscription covers both of you. Your partner unlocks automatically.

More than 400 questions, written for couples who are already past the beginning.

Explore is organized into six collections: Get to Know You, Love and Appreciation, Talk It Through, Dream Together, Life Together, and Fun and Play. Send one whenever you want to ask something the daily question would not have reached.

Stoke is not therapy. It is not a quiz. It is not a game. It is the daily practice of paying attention to the person you chose.

Private by design: your answers are shared with your partner and no one else. We never send what you write to an AI service, we do not sell your data, and there are no ads or trackers in the app.

Just the two of you, tending what matters.

## Promotional Text (170 chars max, updatable without a build)

A question a day for the two of you. Score it, write a note, see what the other said. Where you are close. Where you differ. Which way it is moving.

## Keywords (100 chars max, comma-separated)

relationship,marriage,married,husband,wife,conversation starters,daily questions,intimacy,partner

Dropped from the previous list: `couples` and `connection` (both already in the
app name — Apple indexes the name, so repeating them wastes slots) and
`date night` (that feature is flagged off; keywording a feature the app does
not ship invites a 2.3.1 mismatch).

## What's New

**Not used for the 1.0 submission** — App Store Connect does not show release
notes on a first release. Hold this for the first update:

> Follow-up questions now show the question and both answers that produced them, so you can see what you actually said before you answer the next one. Revisit in Explore opens properly. Plus quieter fixes to notifications and history.

## Category

Primary: Lifestyle
Secondary: Health & Fitness

## Age Rating

17+ — relationship and intimate themes, freeform text between partners.

No unrestricted web access · no gambling or simulated gambling · no horror
themes · no profanity or crude humor · no alcohol, drug or tobacco references ·
no contests · no medical or treatment information.

Note for the questionnaire: Stoke accepts freeform text between two linked
adults and detects crisis language to surface support resources. That is a
safety feature, not medical content.

## Privacy Policy URL

https://stoke.llc/privacy

**Verified 200 on 2026-11-14.** Do NOT use `/privacy.html` — it returns 404.
Fallback if the apex ever stops resolving: https://stoke-5f762.web.app/privacy

**BLOCKED:** the page currently served is dated July 9, 2026. The rewrite is
committed (`hosting/privacy.html`) and not deployed, pending a legal read and a
working contact address — `stoke.llc` has no MX records, so the
`privacy@stoke.llc` printed on the page receives nothing.

## Support URL

https://stoke.llc/support

**Verified 200.** Same MX problem: the page's contact address does not receive
mail. Apple expects a support contact that works.

## Marketing URL

https://stoke.llc

## Copyright

2026 Omnific Collective, LLC

## Subscriptions to attach to the version

| Product | Price | Notes |
|---|---|---|
| `stoke_premium_annual` | $49.99/year | **14-day free trial — CONFIRMED in ASC by Adam on 2026-11-21.** The app says 14 days, annual only, in the paywall CTA, the subline and both Terms documents. App and StoreKit agree. |
| `stoke_premium_monthly` | $9.99/month | **No trial.** The paywall CTA and subline now drop the trial language when monthly is selected. If ASC does carry a monthly trial, tell the studio and the copy comes back. |

Display name in ASC should carry the couple framing — "Stoke Premium (Couple)" —
because one subscription covering both partners is the thing competitors do not
do, and the review notes should say so plainly.

The $149.99 lifetime product listed in the launch checklist does not exist in
the code or in any ASC record I can see. Recommend cutting it from v1.

---

## Screenshot shot list (v1 — 10 frames)

Apple allows 10 screenshots. 6.7" is required. A 6.1" set is optional but recommended.

**Capture against build 75 + OTA `13263588` or later.** The previous 12-frame
list is retired: pairing and onboarding drop so the paywall (guideline 3.1.2)
stays in the set.

| # | Screen | What it must show | Caption |
|---|---|---|---|
| 1 | Today — daily question | The ink hero card, score dots, note field, partner's name rendered | One question a day. Both of you answer. |
| 2 | Today — sealed | Sealed state while you wait, with the Try This card below | Your answer waits until theirs arrives. |
| 3 | Today — reveal | Both answers side by side with both scores | See what the other said. |
| 4 | Follow-up — divergence | The follow-up card with the source block OPEN, showing the originating question and both answers | When your scores disagree, that is the conversation. |
| 5 | Us — the lead card | The ink card for the widest gap, with both scores on the shared rail | Where you are close. Where you differ. |
| 6 | Us — the map | The shared-scale rows, widest gap first, legend visible | Every dimension on one scale. |
| 7 | Explore — collections | The six collections | Six collections. 345 questions to send. |
| 8 | Explore — reveal | A question you sent, both answers open | Ask what the daily question would not have reached. |
| 9 | Reactions | The reaction row on a revealed answer | Love. Spark. Smile. Moved. |
| 10 | Paywall | The premium card, couple-scoped line visible, trial CTA and post-trial price in the same frame | One subscription covers you both. |

Frames 5 and 6 replace the old "Hearth grid" and "Hearth reveal": Hearth was
merged into the Us tab and is no longer a separate tab. Explore has six
collections, not 12 category cards.

**Explore count (verified 2026-12-24 against seed on `main`):** 345 active
prompts carry `explore_collection` (`data/seed-prompts-v6.json`:
65 / 75 / 25 / 25 / 130 / 25). The 405 scored daily prompts are a separate
count (`seed-prompts-v5.json` 60 + `seed-prompts-v6.json` 345). Frame 7
must not say "Over 400 questions" or "More than 400 questions" — that claim
is true of the daily library, not of Explore.

**Nothing in this shot list has been captured yet.** Shoot against the live
OTA, not from memory of an earlier build.

Frame 4 is the one to shoot carefully — the source block is the clearest
single image of what makes Stoke different from an app that just compares
answers, and it shipped on 2026-11-14.

---

## Guideline 3.1.2 subscription terms (paste into the App Description)

Stoke Premium is an auto-renewable subscription. One subscription covers both linked partners.

- Annual: 14-day free trial, then $49.99 per year
- Monthly: $9.99 per month, no trial
- Payment is charged to your Apple ID at confirmation of purchase
- The subscription renews automatically unless turned off at least 24 hours before the end of the current period
- Your account is charged for renewal within 24 hours of the end of the current period
- Manage or cancel anytime in your Apple ID Account Settings
- Deleting the app does not cancel the subscription

Terms of Use: https://stoke.llc/terms
Privacy Policy: https://stoke.llc/privacy

Do not use `/terms.html` or `/privacy.html` — those paths 404. The extensionless URLs are the live ones.

---

## App Review Notes

Stoke pairs two partners into a couple. The daily question stays sealed until both have answered. For review we maintain a pre-paired demo couple, staged so the loop works on a single device (run `functions/src/scripts/seedReviewerCouple.ts --apply` each morning of the review window):

- Sign in as Partner B: stoke.uitest.b@example.com / StokeUITest2026!
- Partner A (already answered today): stoke.uitest.a@example.com / StokeUITest2026!

One-device path, signed in as Partner B:
1. The Today tab shows today's question. Partner A has already answered — their response is sealed until you reply.
2. Answer on the 1 to 10 scale and add a short note. The reveal opens: both answers side by side.
3. Score a 9 or 10 and a same-day follow-up (a deepener) appears after the reveal.
4. The Us tab is the merged Hearth + alignment view: current-month history, the couch queue, and the alignment map. There is no separate Hearth tab.
5. Explore holds six collections (Get to Know You, Love and Appreciation, Talk It Through, Dream Together, Life Together, Fun and Play). From Explore you can send Partner A a question.

Notes for the reviewer:
- v1 tabs are Today, Explore, Us, and Profile.
- The demo couple already has a premium entitlement, so premium surfaces stay open without a purchase. The paywall is reachable from Profile → the plan row. Subscriptions use RevenueCat + StoreKit. A sandbox Apple ID can test the 14-day annual trial.
- Stoke is a relationship app, not therapy or medical care. Crisis language in a written note surfaces support resources.
- User-generated content is private 1:1 between two linked partners. Notifications are requested after the first answer, not at launch.
- Account deletion and data export are in Settings.

---

## BLOCKED — do not submit until these are settled

0. **The IAP review screenshot is missing**, and the subscription's **Review Information** section is empty. Apple requires it. Found 2026-11-21 on the Stoke Premium Annual page.
0b. **The subscription has never been approved** — status is *Prepare for Submission*, and ASC states the first auto-renewable subscription must be submitted WITH a new app version. The subscription and the app go to review together; this is not a step that can be cleared in advance, so its metadata must be complete at submission time.
0c. **Display name is "Annual"**, which is what a customer sees at the purchase sheet. Recommend **"Stoke Premium (Couple)"** — one subscription covering both partners is the differentiator competitors lack, and the purchase sheet is where it lands hardest. The description beneath it is already right.

1. ~~**Trial length.**~~ **CLOSED 2026-11-21.** Adam confirmed in App Store Connect: the annual product carries a **14-day introductory offer**. The app was defaulted to 14/annual-only earlier the same day and is already live via OTA `e7a472a2`, so app copy and StoreKit now agree. One loose end: nobody has checked whether `stoke_premium_monthly` also carries an offer — the app currently promises none there, which is the safe direction.
2. **Support and privacy contact.** `stoke.llc` has no MX records; both published
   addresses bounce. **This is now the longest remaining external clock** — DNS
   propagation can take up to 24 hours.
3. **The hosted privacy policy** is still the July version.
4. ~~**Free-vs-premium for the merged Us/Hearth.**~~ **DECIDED 2026-11-21 (CEO,
   founder may veto):** keep exactly what `premiumGates.ts` already documents.
   Free forever — the daily loop, the reveal, reactions, answering a question
   your partner sent, skipping, the first follow-up, three explore sends a
   month, **and the current month's history including the couch queue and the
   "we talked" mark**. Premium — unlimited follow-ups, unlimited sends, full
   history and trends, and the Us alignment map.

   The free path is real again as of `ad8b053`: the tending section was gated
   behind the premium check by the Hearth merge, which hid from free couples
   the one thing premiumGates calls "always free, forever". The listing now
   claims the free current month, because it is now true.

## Claims deliberately left out

- **"No other app does this."** Unverifiable comparative claim against Paired,
  Agapé and Flamme. A 2.3.1 risk and not worth defending.
- **The progressive trial** (days 8-21 throttling). The unused
  `src/utils/trialPhase.ts` helper is removed. It was never in the product,
  so it is not in the listing.
- **Insights.** `FEATURES.insights` is false. The paywall history bullet now
  reads "Your full history and trends".
- **Encryption.** There is no field-level or end-to-end encryption. "Private by
  design" is the honest line and the one used above.
- **Streaks.** Flagged off and doctrine-violating. Not claimed anywhere.

## Verified for this rewrite (2026-11-14)

| Claim | How it was checked |
|---|---|
| 400+ questions | Production Firestore: 405 docs with `response_format == 'scale'`, matching the seed exactly |
| Six Explore collections | `src/config/exploreCollections.ts` labels; all six populated in production (65/75/25/25/130/25 = 345) |
| Free tier | `premiumGates.ts`: `FREE_FOLLOW_UP_TASTE = 1`, `FREE_EXPLORE_SENDS_PER_MONTH = 3`, daily loop and reactions always free, answering a received question never gated |
| Premium tier | `premiumGates.ts`: unlimited follow-ups and sends, history and trends, Us alignment map |
| One subscription covers both | Entitlement is couple-scoped end-to-end (webhook → `couples.premium_until` + `/subscriptions`) |
| 12 dimensions | The scoring taxonomy, unchanged by the Explore restructure |
| No AI sees your answers | Only `generateAIPrompts` and `autoGeneratePrompts` are deployed, and both send library prompt text; `generateCoachingInsight` and `computeRelationshipPulse` are not deployed |
| No ads or trackers | No advertising or analytics SDKs in the dependency tree; events are first-party |
| Privacy/support URLs | `curl`: `/privacy` 200, `/privacy.html` **404**, `/support` 200, `/terms` 200 |

## Verified 2026-12-24 (pre-submit)

| Claim | How it was checked |
|---|---|
| 405 scored daily prompts | `data/seed-prompts-v5.json` (60) + `data/seed-prompts-v6.json` (345), all `response_format == 'scale'` |
| 345 Explore questions | Every v6 prompt has `explore_collection`; v4 and v5 have none. Explore UI queries `explore_collection` + `status == 'active'` |
| Frame 7 "Over 400 questions" | **Not accurate** for Explore. Use 345, or keep "more than 400" only on the daily-library line in the description |
| Six collections | `src/config/exploreCollections.ts` |
| Us tab, merged Hearth | `app/(app)/_layout.tsx` titles: Today, Explore, Us, Profile |
